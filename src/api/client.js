/**
 * api/client.js - thin, dependency-free HTTP client on top of `fetch`.
 *
 * Features:
 *  - base URL joining and default headers
 *  - per-request timeout via AbortController (composed with a caller signal)
 *  - retries with exponential backoff + jitter for 429 and 5xx responses
 *  - honors the `Retry-After` header (seconds or HTTP-date)
 *  - injectable `fetchImpl`, `sleep` and `jitter` so tests are fast and
 *    deterministic
 */

import { AppError, RateLimitError, TimeoutError } from '../errors.js';

/** Default headers sent with every request. */
export const DEFAULT_HEADERS = Object.freeze({ accept: 'application/json' });

/** @param {number} ms */
export function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Parse a Retry-After header value into milliseconds.
 * Accepts a number of seconds or an HTTP date. Returns undefined when absent
 * or unparsable.
 * @param {string|null|undefined} value
 * @param {number} [nowMs] injected clock for HTTP-date parsing (tests)
 * @returns {number|undefined}
 */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value === null || value === undefined || value === '') return undefined;
  const trimmed = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.max(0, Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - nowMs);
}

/** True for statuses worth retrying. */
export function isRetryableStatus(status) {
  return status === 429 || status === 408 || (status >= 500 && status <= 599);
}

/**
 * Compute the backoff delay for an attempt (0-based).
 * Exponential base with "equal jitter": half fixed, half random.
 *
 * @param {number} attempt
 * @param {object} [options]
 * @param {number} [options.baseMs]
 * @param {number} [options.maxMs]
 * @param {() => number} [options.jitter] returns [0,1)
 * @returns {number}
 */
export function backoffDelay(attempt, { baseMs = 200, maxMs = 10_000, jitter = Math.random } = {}) {
  const exp = Math.min(maxMs, baseMs * 2 ** attempt);
  const half = exp / 2;
  return Math.round(half + half * jitter());
}

/**
 * HTTP error carrying the response status and a safe body summary.
 */
export class HttpError extends AppError {
  /**
   * @param {number} status
   * @param {string} message
   * @param {object} [options]
   */
  constructor(status, message, { details, cause } = {}) {
    super(message, { code: `HTTP_${status}`, status, details, cause });
  }
}

/**
 * @typedef {object} ApiClientOptions
 * @property {string} baseUrl
 * @property {number} [timeoutMs]
 * @property {number} [maxRetries]
 * @property {number} [retryBaseMs]
 * @property {number} [retryMaxMs]
 * @property {Record<string,string>} [headers]
 * @property {typeof fetch} [fetchImpl]
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {() => number} [jitter]
 * @property {object} [logger] anything with debug/info/warn/error methods
 */

export class ApiClient {
  /** @param {ApiClientOptions} options */
  constructor({
    baseUrl,
    timeoutMs = 10_000,
    maxRetries = 2,
    retryBaseMs = 200,
    retryMaxMs = 10_000,
    headers = {},
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    jitter = Math.random,
    logger,
  } = {}) {
    if (!baseUrl) throw new TypeError('ApiClient: baseUrl is required');
    if (typeof fetchImpl !== 'function') throw new TypeError('ApiClient: fetch implementation is not available');
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.retryBaseMs = retryBaseMs;
    this.retryMaxMs = retryMaxMs;
    this.headers = { ...DEFAULT_HEADERS, ...headers };
    this.fetchImpl = fetchImpl;
    this.sleep = sleep;
    this.jitter = jitter;
    this.logger = logger;
  }

  /**
   * Build a full URL for a path.
   * @param {string} path
   * @param {Record<string, string|number|boolean|undefined|null>} [query]
   */
  url(path = '/', query) {
    const base = /^https?:\/\//i.test(path) ? path : `${this.baseUrl}/${String(path).replace(/^\/+/, '')}`;
    const u = new URL(base);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  /**
   * Perform a request with timeout and retries.
   *
   * @param {string} path path relative to baseUrl (or absolute URL)
   * @param {object} [options]
   * @param {string} [options.method]
   * @param {Record<string, string|number|boolean|undefined|null>} [options.query]
   * @param {unknown} [options.body] serialized as JSON unless a string/Buffer
   * @param {Record<string,string>} [options.headers]
   * @param {number} [options.timeoutMs]
   * @param {number} [options.maxRetries]
   * @param {AbortSignal} [options.signal] caller cancellation
   * @param {'json'|'text'|'response'} [options.parse]
   * @returns {Promise<any>}
   */
  async request(path, options = {}) {
    const {
      method = 'GET',
      query,
      body,
      headers = {},
      timeoutMs = this.timeoutMs,
      maxRetries = this.maxRetries,
      signal,
      parse = 'json',
    } = options;

    const url = this.url(path, query);
    const init = { method: method.toUpperCase(), headers: { ...this.headers, ...headers } };
    if (body !== undefined) {
      if (typeof body === 'string' || body instanceof Uint8Array) {
        init.body = body;
      } else {
        init.body = JSON.stringify(body);
        init.headers['content-type'] ??= 'application/json';
      }
    }

    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let res;
      try {
        res = await this.#fetchWithTimeout(url, init, timeoutMs, signal);
      } catch (err) {
        // Timeouts and caller aborts are terminal.
        if (err instanceof TimeoutError) throw err;
        if (signal?.aborted) throw err;
        lastError = err;
        if (attempt < maxRetries) {
          const delay = backoffDelay(attempt, { baseMs: this.retryBaseMs, maxMs: this.retryMaxMs, jitter: this.jitter });
          this.logger?.warn?.('api request failed, retrying', { url, method: init.method, attempt: attempt + 1, delayMs: delay, error: err });
          await this.sleep(delay);
          continue;
        }
        throw new AppError(`Network error: ${err?.message ?? err}`, { code: 'NETWORK_ERROR', status: 502, cause: err });
      }

      if (isRetryableStatus(res.status) && attempt < maxRetries) {
        const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
        const delay = retryAfterMs ?? backoffDelay(attempt, { baseMs: this.retryBaseMs, maxMs: this.retryMaxMs, jitter: this.jitter });
        this.logger?.warn?.('api responded with retryable status', {
          url,
          method: init.method,
          status: res.status,
          attempt: attempt + 1,
          delayMs: delay,
        });
        await discardBody(res);
        await this.sleep(delay);
        continue;
      }

      return await this.#handleResponse(res, { url, method: init.method, parse });
    }

    throw lastError; // unreachable, loop always returns or throws
  }

  async #fetchWithTimeout(url, init, timeoutMs, callerSignal) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const onAbort = () => controller.abort();
    callerSignal?.addEventListener?.('abort', onAbort, { once: true });
    if (callerSignal?.aborted) controller.abort();

    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (timedOut) throw new TimeoutError(`Request timed out after ${timeoutMs}ms`, { timeoutMs, cause: err });
      throw err;
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener?.('abort', onAbort);
    }
  }

  async #handleResponse(res, { url, method, parse }) {
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
      const text = await safeText(res);
      throw new RateLimitError('Rate limited by upstream API', {
        retryAfter: retryAfterMs === undefined ? undefined : Math.ceil(retryAfterMs / 1000),
        details: { status: res.status, body: summarize(text), url },
      });
    }
    if (!res.ok) {
      const text = await safeText(res);
      throw new HttpError(res.status, `HTTP ${res.status} ${res.statusText || ''}`.trim(), {
        details: { status: res.status, body: summarize(text), url, method },
      });
    }
    if (parse === 'response') return res;
    if (res.status === 204) return undefined;
    const text = await res.text();
    if (parse === 'text') return text;
    if (text === '') return undefined;
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new AppError('Upstream returned invalid JSON', {
        code: 'INVALID_JSON',
        status: 502,
        cause: err,
        details: { url, body: summarize(text) },
      });
    }
  }

  /** @param {string} path @param {object} [options] */
  get(path, options) { return this.request(path, { ...options, method: 'GET' }); }
  /** @param {string} path @param {unknown} [body] @param {object} [options] */
  post(path, body, options) { return this.request(path, { ...options, method: 'POST', body }); }
  /** @param {string} path @param {unknown} [body] @param {object} [options] */
  put(path, body, options) { return this.request(path, { ...options, method: 'PUT', body }); }
  /** @param {string} path @param {unknown} [body] @param {object} [options] */
  patch(path, body, options) { return this.request(path, { ...options, method: 'PATCH', body }); }
  /** @param {string} path @param {object} [options] */
  delete(path, options) { return this.request(path, { ...options, method: 'DELETE' }); }
}

async function discardBody(res) {
  try {
    await res.body?.cancel?.();
    if (!res.body) await res.text();
  } catch {
    /* ignore */
  }
}

async function safeText(res) {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

/** Truncate a response body for safe inclusion in errors. */
function summarize(text, limit = 300) {
  if (!text) return '';
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

export default ApiClient;
