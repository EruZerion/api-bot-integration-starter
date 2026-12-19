/**
 * webhook/server.js - a small, dependency-free webhook receiver.
 *
 * Pipeline:
 *   raw body  ->  HMAC-SHA256 signature check  ->  JSON parse  ->  route
 *
 * Every request body is read as raw bytes first: signatures must be computed
 * over the exact bytes that were sent, never over re-serialized JSON.
 */

import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../errors.js';

export const DEFAULT_SIGNATURE_HEADER = 'x-signature-256';
export const DEFAULT_MAX_BODY_BYTES = 1_000_000;

/**
 * Compute the signature for a payload.
 *
 * @param {string} secret
 * @param {Buffer|string} rawBody
 * @returns {string} "sha256=<hex>"
 */
export function signPayload(secret, rawBody) {
  if (typeof secret !== 'string' || secret.length === 0) throw new TypeError('secret must be a non-empty string');
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
}

/**
 * Constant-time signature verification.
 *
 * Accepts "sha256=<hex>" or a bare hex digest. Returns false (never throws)
 * for missing/malformed signatures or wrong-length digests.
 *
 * @param {object} options
 * @param {string} options.secret
 * @param {Buffer|string} options.rawBody
 * @param {string|null|undefined} options.signature
 * @returns {boolean}
 */
export function verifySignature({ secret, rawBody, signature }) {
  if (typeof secret !== 'string' || secret.length === 0) return false;
  if (typeof signature !== 'string' || signature.trim() === '') return false;

  const providedHex = signature.trim().replace(/^sha256=/i, '');
  if (!/^[0-9a-f]{64}$/i.test(providedHex)) return false;

  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const provided = Buffer.from(providedHex, 'hex');
  // timingSafeEqual throws on length mismatch; both are 32 bytes here, but
  // keep the guard explicit for robustness.
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/**
 * Read a request body with a size limit.
 *
 * @param {http.IncomingMessage} req
 * @param {number} [maxBytes]
 * @returns {Promise<Buffer>}
 */
export function readBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return; // keep draining, discard
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new AppError(`Request body exceeds ${maxBytes} bytes`, { code: 'PAYLOAD_TOO_LARGE', status: 413 }));
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => reject(err));
    req.on('aborted', () => reject(new AppError('Request aborted', { code: 'REQUEST_ABORTED', status: 400 })));
  });
}

/**
 * Send a JSON response.
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string,string>} [headers]
 */
export function sendJson(res, status, body, headers = {}) {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

/**
 * Normalize a route handler's return value into an HTTP response.
 * Handlers may return:
 *   - a string            -> 200 text/plain
 *   - any other value     -> 200 JSON
 *   - { status, body, headers } -> custom response
 *   - undefined           -> handler already wrote the response
 *
 * @param {http.ServerResponse} res
 * @param {unknown} result
 */
export async function sendResult(res, result) {
  if (res.headersSent || res.writableEnded) return;
  if (result === undefined) {
    res.writeHead(204).end();
    return;
  }
  if (typeof result === 'string') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(result);
    return;
  }
  if (result && typeof result === 'object' && 'status' in result && ('body' in result || 'headers' in result)) {
    const { status = 200, body = null, headers = {} } = result;
    if (typeof body === 'string') {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers });
      res.end(body);
    } else {
      sendJson(res, status, body, headers);
    }
    return;
  }
  sendJson(res, 200, result);
}

/**
 * @typedef {object} RouteOptions
 * @property {boolean} [public] skip signature verification (e.g. GET /health)
 */

/**
 * A route handler.
 * @callback RouteHandler
 * @param {object} ctx
 * @param {http.IncomingMessage} ctx.req
 * @param {http.ServerResponse} ctx.res
 * @param {unknown} ctx.body parsed JSON (undefined when the body is empty)
 * @param {Buffer} ctx.rawBody
 * @param {string} ctx.method
 * @param {string} ctx.path
 * @param {URLSearchParams} ctx.query
 * @returns {unknown|Promise<unknown>}
 */

/**
 * Create the webhook HTTP server.
 *
 * @param {object} options
 * @param {string} options.secret HMAC secret for signature verification
 * @param {Record<string, RouteHandler|{handler: RouteHandler, public?: boolean}>} [options.routes]
 *        keys are "METHOD /path", e.g. "POST /webhook"
 * @param {string} [options.signatureHeader]
 * @param {number} [options.maxBodyBytes]
 * @param {object} [options.logger]
 * @param {boolean} [options.requireSignature] default true
 * @returns {http.Server}
 */
export function createWebhookServer({
  secret,
  routes = {},
  signatureHeader = DEFAULT_SIGNATURE_HEADER,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  logger,
  requireSignature = true,
} = {}) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new TypeError('createWebhookServer: secret is required');
  }

  /** @type {Map<string, {method: string, path: string, handler: RouteHandler, public: boolean}>} */
  const table = new Map();
  for (const [key, value] of Object.entries(routes)) {
    const [method, ...pathParts] = key.trim().split(/\s+/);
    const path = pathParts.join(' ');
    if (!method || !path) throw new TypeError(`Invalid route key "${key}", expected "METHOD /path"`);
    const isFn = typeof value === 'function';
    const handler = isFn ? value : value?.handler;
    if (typeof handler !== 'function') throw new TypeError(`Route "${key}" has no handler function`);
    table.set(`${method.toUpperCase()} ${path}`, {
      method: method.toUpperCase(),
      path,
      handler,
      public: isFn ? false : Boolean(value.public),
    });
  }

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    res.on('finish', () => {
      logger?.info?.('webhook request', { method, path, status: res.statusCode, durationMs: Date.now() - started });
    });

    try {
      const route = table.get(`${method} ${path}`);
      if (!route) {
        req.resume(); // drain any request body so the connection can be reused
        const allowed = [...table.values()].filter((r) => r.path === path).map((r) => r.method);
        if (allowed.length) {
          sendJson(res, 405, { error: 'method not allowed' }, { allow: allowed.join(', ') });
        } else {
          sendJson(res, 404, { error: 'not found' });
        }
        return;
      }

      const rawBody = await readBody(req, maxBodyBytes);

      if (requireSignature && !route.public) {
        const signature = req.headers[signatureHeader];
        const valid = verifySignature({
          secret,
          rawBody,
          signature: Array.isArray(signature) ? signature[0] : signature,
        });
        if (!valid) {
          logger?.warn?.('webhook rejected: invalid signature', { method, path });
          sendJson(res, 401, { error: 'invalid signature' });
          return;
        }
      }

      let body;
      if (rawBody.length > 0) {
        const text = rawBody.toString('utf8');
        const contentType = String(req.headers['content-type'] ?? '');
        if (contentType.includes('application/json') || looksLikeJson(text)) {
          try {
            body = JSON.parse(text);
          } catch {
            sendJson(res, 400, { error: 'invalid JSON body' });
            return;
          }
        } else {
          body = text;
        }
      }

      const result = await route.handler({ req, res, body, rawBody, method, path, query: url.searchParams });
      await sendResult(res, result);
    } catch (err) {
      const status = err instanceof AppError ? err.status : 500;
      if (status >= 500) logger?.error?.('webhook error', { method, path, error: err });
      else logger?.warn?.('webhook request rejected', { method, path, status, error: err });
      sendJson(res, status, { error: status >= 500 ? 'internal server error' : err?.message ?? 'bad request' });
    }
  });

  server.routes = [...table.keys()];
  return server;
}

function looksLikeJson(text) {
  const t = text.trimStart();
  return t.startsWith('{') || t.startsWith('[') || t.startsWith('"');
}

export default createWebhookServer;
