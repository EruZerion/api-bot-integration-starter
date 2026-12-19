import test from 'node:test';
import assert from 'node:assert/strict';

import { ApiClient, HttpError, parseRetryAfter, backoffDelay, isRetryableStatus } from '../src/api/client.js';
import { AppError, RateLimitError, TimeoutError } from '../src/errors.js';

const BASE = 'http://api.test';

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** fetch stub that replays a list of responses or errors. */
function sequence(...items) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const item = items[Math.min(calls.length - 1, items.length - 1)];
    if (item instanceof Error) throw item;
    return typeof item === 'function' ? item(url, init) : item;
  };
  return { fetchImpl, calls };
}

function clientWith(fetchImpl, overrides = {}) {
  const sleeps = [];
  const client = new ApiClient({
    baseUrl: BASE,
    fetchImpl,
    sleep: async (ms) => { sleeps.push(ms); },
    jitter: () => 1, // deterministic: full exponential delay
    retryBaseMs: 200,
    ...overrides,
  });
  return { client, sleeps };
}

test('ApiClient: builds URLs with base path and query', () => {
  const { client } = clientWith(async () => jsonResponse({}));
  assert.equal(client.url('/users', { page: 2, q: 'a b', skip: undefined }), `${BASE}/users?page=2&q=a+b`);
  assert.equal(client.url('users'), `${BASE}/users`);
  assert.equal(client.url('http://other.test/x'), 'http://other.test/x');
});

test('ApiClient: parses JSON and sends body + headers', async () => {
  const { fetchImpl, calls } = sequence(jsonResponse({ id: 1 }));
  const { client } = clientWith(fetchImpl);
  const out = await client.post('/messages', { text: 'hi' }, { headers: { 'x-extra': '1' } });
  assert.deepEqual(out, { id: 1 });
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, '{"text":"hi"}');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.equal(calls[0].init.headers['x-extra'], '1');
  assert.equal(calls[0].init.headers.accept, 'application/json');
});

test('ApiClient: 204 returns undefined, text parse returns raw text', async () => {
  {
    const { client } = clientWith(async () => new Response(null, { status: 204 }));
    assert.equal(await client.delete('/thing'), undefined);
  }
  {
    const { client } = clientWith(async () => new Response('hello', { status: 200 }));
    assert.equal(await client.get('/text', { parse: 'text' }), 'hello');
  }
});

test('ApiClient: retries 429 and honors Retry-After', async () => {
  const { fetchImpl, calls } = sequence(
    new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }),
    jsonResponse({ ok: true }),
  );
  const { client, sleeps } = clientWith(fetchImpl);
  assert.deepEqual(await client.get('/thing'), { ok: true });
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [1000]);
});

test('ApiClient: retries 5xx with exponential backoff', async () => {
  const { fetchImpl, calls } = sequence(
    new Response('boom', { status: 500 }),
    new Response('boom again', { status: 503 }),
    jsonResponse({ ok: true }),
  );
  const { client, sleeps } = clientWith(fetchImpl, { maxRetries: 2 });
  assert.deepEqual(await client.get('/thing'), { ok: true });
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [200, 400]);
});

test('ApiClient: gives up after maxRetries with an HttpError', async () => {
  const { fetchImpl, calls } = sequence(new Response('nope', { status: 500 }));
  const { client, sleeps } = clientWith(fetchImpl, { maxRetries: 2 });
  await assert.rejects(
    () => client.get('/thing'),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 500);
      assert.equal(err.code, 'HTTP_500');
      return true;
    },
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [200, 400]);
});

test('ApiClient: a final 429 becomes RateLimitError with retryAfter seconds', async () => {
  const { fetchImpl } = sequence(new Response('slow', { status: 429, headers: { 'retry-after': '2' } }));
  const { client } = clientWith(fetchImpl, { maxRetries: 0 });
  await assert.rejects(
    () => client.get('/thing'),
    (err) => {
      assert.ok(err instanceof RateLimitError);
      assert.equal(err.retryAfter, 2);
      assert.equal(err.status, 429);
      return true;
    },
  );
});

test('ApiClient: retries network errors, then reports NETWORK_ERROR', async () => {
  {
    const { fetchImpl, calls } = sequence(new Error('ECONNRESET'), jsonResponse({ ok: 1 }));
    const { client, sleeps } = clientWith(fetchImpl);
    assert.deepEqual(await client.get('/thing'), { ok: 1 });
    assert.equal(calls.length, 2);
    assert.deepEqual(sleeps, [200]);
  }
  {
    const { fetchImpl } = sequence(new Error('ECONNRESET'));
    const { client } = clientWith(fetchImpl, { maxRetries: 1 });
    await assert.rejects(
      () => client.get('/thing'),
      (err) => err instanceof AppError && err.code === 'NETWORK_ERROR' && err.status === 502,
    );
  }
});

test('ApiClient: aborts timed-out requests with TimeoutError', async () => {
  const hangingFetch = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
    });
  const { client } = clientWith(hangingFetch, { timeoutMs: 20 });
  await assert.rejects(
    () => client.get('/slow'),
    (err) => {
      assert.ok(err instanceof TimeoutError);
      assert.equal(err.code, 'TIMEOUT');
      assert.equal(err.status, 504);
      return true;
    },
  );
});

test('ApiClient: caller abort signal is respected', async () => {
  const controller = new AbortController();
  const hangingFetch = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  const { client } = clientWith(hangingFetch, { timeoutMs: 5000 });
  const promise = client.get('/slow', { signal: controller.signal });
  controller.abort();
  await assert.rejects(promise, (err) => err.name === 'AbortError');
});

test('ApiClient: invalid JSON from upstream is an INVALID_JSON AppError', async () => {
  const { client } = clientWith(async () => new Response('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  await assert.rejects(
    () => client.get('/thing'),
    (err) => err instanceof AppError && err.code === 'INVALID_JSON' && err.status === 502,
  );
});

test('parseRetryAfter: seconds, HTTP-date and junk', () => {
  assert.equal(parseRetryAfter('3'), 3000);
  assert.equal(parseRetryAfter('0'), 0);
  assert.equal(parseRetryAfter('1.5'), 1500);
  assert.equal(parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT', Date.parse('Wed, 21 Oct 2015 07:27:30 GMT')), 30_000);
  assert.equal(parseRetryAfter('soon'), undefined);
  assert.equal(parseRetryAfter(''), undefined);
  assert.equal(parseRetryAfter(null), undefined);
});

test('backoffDelay: exponential with equal jitter', () => {
  assert.equal(backoffDelay(0, { baseMs: 200, jitter: () => 1 }), 200);
  assert.equal(backoffDelay(1, { baseMs: 200, jitter: () => 1 }), 400);
  assert.equal(backoffDelay(2, { baseMs: 200, jitter: () => 0 }), 400); // half of 800
  assert.equal(backoffDelay(50, { baseMs: 200, maxMs: 5000, jitter: () => 1 }), 5000);
});

test('isRetryableStatus: only 429, 408 and 5xx', () => {
  for (const s of [408, 429, 500, 502, 503, 599]) assert.equal(isRetryableStatus(s), true, String(s));
  for (const s of [200, 201, 301, 400, 401, 403, 404, 422]) assert.equal(isRetryableStatus(s), false, String(s));
});
