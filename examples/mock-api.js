/**
 * examples/mock-api.js - a tiny local API used by the demo and tests.
 *
 * Endpoints (all dummy data, no real personal information):
 *   GET  /health              -> { status: 'ok' }
 *   GET  /users               -> list of dummy users
 *   GET  /users/:id           -> one dummy user or 404
 *   POST /messages            -> echoes { id, text, receivedAt }
 *   GET  /flaky?failures=2    -> responds 503 the first N times, then 200
 *   GET  /slow?ms=500        -> responds after a delay (timeout demos)
 *
 * Run directly:  node examples/mock-api.js   (PORT defaults to 3000)
 */

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createLogger } from '../src/logger.js';

export const DUMMY_USERS = Object.freeze([
  { id: 'u_001', name: 'Alice Example', email: 'alice@example.com', role: 'admin' },
  { id: 'u_002', name: 'Bob Example', email: 'bob@example.com', role: 'member' },
  { id: 'u_003', name: 'Carol Example', email: 'carol@example.com', role: 'member' },
]);

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      if (!data) return resolve(undefined);
      try { resolve(JSON.parse(data)); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

/**
 * Create the mock API server (not yet listening).
 * @param {object} [options]
 * @param {object[]} [options.users]
 * @param {object} [options.logger]
 * @returns {http.Server}
 */
export function createMockApi({ users = DUMMY_USERS, logger } = {}) {
  let flakyHits = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = (req.method ?? 'GET').toUpperCase();
    logger?.debug?.('mock api request', { method, path: url.pathname });

    // Simple artificial failures for retry demos.
    const failures = Number(url.searchParams.get('failures') ?? 0);
    if (url.pathname === '/flaky') {
      flakyHits += 1;
      if (flakyHits <= failures) {
        res.setHeader('retry-after', '1');
        sendJson(res, flakyHits % 2 === 0 ? 429 : 503, { error: 'temporary failure', attempt: flakyHits });
        return;
      }
      sendJson(res, 200, { ok: true, attempts: flakyHits });
      return;
    }

    if (url.pathname === '/slow') {
      const ms = Math.min(10_000, Math.max(0, Number(url.searchParams.get('ms') ?? 500)));
      setTimeout(() => sendJson(res, 200, { sleptMs: ms }), ms).unref?.();
      return;
    }

    if (url.pathname === '/health' && method === 'GET') {
      sendJson(res, 200, { status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
      return;
    }

    if (url.pathname === '/users' && method === 'GET') {
      sendJson(res, 200, { data: users, count: users.length });
      return;
    }

    const userMatch = /^\/users\/([^/]+)$/.exec(url.pathname);
    if (userMatch && method === 'GET') {
      const id = decodeURIComponent(userMatch[1]);
      const user = users.find((u) => u.id === id);
      if (!user) return sendJson(res, 404, { error: 'user not found' });
      return sendJson(res, 200, user);
    }

    if (url.pathname === '/messages' && method === 'POST') {
      let body;
      try {
        body = await readJson(req);
      } catch {
        return sendJson(res, 400, { error: 'invalid JSON' });
      }
      if (!body || typeof body.text !== 'string' || body.text.trim() === '') {
        return sendJson(res, 422, { error: 'text is required' });
      }
      return sendJson(res, 201, { id: `msg_${Date.now().toString(36)}`, text: body.text, receivedAt: new Date().toISOString() });
    }

    sendJson(res, 404, { error: 'not found' });
  });

  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const logger = createLogger({ level: process.env.LOG_LEVEL ?? 'info' });
  const port = Number(process.env.PORT ?? 3000);
  const server = createMockApi({ logger });
  server.listen(port, () => {
    logger.info('mock API listening', { url: `http://localhost:${port}`, endpoints: ['/health', '/users', '/users/:id', '/messages', '/flaky', '/slow'] });
  });
}

export default createMockApi;
