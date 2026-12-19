import test from 'node:test';
import assert from 'node:assert/strict';

import { createWebhookServer, signPayload, verifySignature } from '../src/webhook/server.js';
import { ValidationError } from '../src/errors.js';

const SECRET = 'test_webhook_secret_1234567890';

async function start(t, { routes = {}, ...options } = {}) {
  const server = createWebhookServer({ secret: SECRET, routes, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

function post(url, payload, signature, extraHeaders = {}) {
  return fetch(`${url}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(signature === undefined ? {} : { 'x-signature-256': signature }), ...extraHeaders },
    body: payload,
  });
}

const echoRoute = {
  'POST /webhook': async ({ body, rawBody }) => ({ received: body, rawLength: rawBody.length }),
};

test('signPayload: stable HMAC-SHA256 format', () => {
  const sig = signPayload(SECRET, 'hello');
  assert.match(sig, /^sha256=[0-9a-f]{64}$/);
  assert.equal(sig, signPayload(SECRET, 'hello'));
  assert.notEqual(sig, signPayload(SECRET, 'hello!'));
  assert.throws(() => signPayload('', 'x'), TypeError);
});

test('verifySignature: accepts prefixed and bare hex, rejects tampering', () => {
  const body = Buffer.from('{"a":1}');
  const sig = signPayload(SECRET, body);
  assert.equal(verifySignature({ secret: SECRET, rawBody: body, signature: sig }), true);
  assert.equal(verifySignature({ secret: SECRET, rawBody: body, signature: sig.slice('sha256='.length) }), true);
  assert.equal(verifySignature({ secret: SECRET, rawBody: Buffer.from('{"a":2}'), signature: sig }), false);
  assert.equal(verifySignature({ secret: 'other secret', rawBody: body, signature: sig }), false);
  assert.equal(verifySignature({ secret: SECRET, rawBody: body, signature: 'sha256=deadbeef' }), false);
  assert.equal(verifySignature({ secret: SECRET, rawBody: body, signature: '' }), false);
  assert.equal(verifySignature({ secret: SECRET, rawBody: body, signature: undefined }), false);
  assert.equal(verifySignature({ secret: '', rawBody: body, signature: sig }), false);
});

test('webhook: valid signature is accepted and body is parsed', async (t) => {
  const { url } = await start(t, { routes: echoRoute });
  const payload = JSON.stringify({ message: '!ping', userId: 'u1', token: 'should-stay-in-body' });
  const res = await post(url, payload, signPayload(SECRET, payload));
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.received.message, '!ping');
  assert.equal(json.rawLength, Buffer.byteLength(payload));
});

test('webhook: invalid or missing signature returns 401', async (t) => {
  const { url } = await start(t, { routes: echoRoute });
  const payload = JSON.stringify({ message: 'hi' });

  const wrongSecret = await post(url, payload, signPayload('some-other-secret-000000', payload));
  assert.equal(wrongSecret.status, 401);
  assert.deepEqual(await wrongSecret.json(), { error: 'invalid signature' });

  const missing = await post(url, payload);
  assert.equal(missing.status, 401);

  const malformed = await post(url, payload, 'sha256=nothex');
  assert.equal(malformed.status, 401);

  // Tampered body with a signature computed for the original payload.
  const tampered = await post(url, JSON.stringify({ message: 'evil' }), signPayload(SECRET, payload));
  assert.equal(tampered.status, 401);
});

test('webhook: 401 response never leaks the expected signature or secret', async (t) => {
  const { url } = await start(t, { routes: echoRoute });
  const payload = JSON.stringify({ message: 'hi' });
  const res = await post(url, payload, 'sha256=deadbeef');
  const text = await res.text();
  assert.ok(!text.includes(SECRET));
  assert.ok(!text.includes(signPayload(SECRET, payload)));
});

test('webhook: 404 for unknown paths and 405 with Allow for wrong methods', async (t) => {
  const { url } = await start(t, { routes: echoRoute });

  const notFound = await fetch(`${url}/nope`, { method: 'POST' });
  assert.equal(notFound.status, 404);
  assert.deepEqual(await notFound.json(), { error: 'not found' });

  const wrongMethod = await fetch(`${url}/webhook`, { method: 'GET' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  assert.deepEqual(await wrongMethod.json(), { error: 'method not allowed' });
});

test('webhook: invalid JSON with a valid signature returns 400', async (t) => {
  const { url } = await start(t, { routes: echoRoute });
  const payload = '{"broken": ';
  const res = await post(url, payload, signPayload(SECRET, payload));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'invalid JSON body' });
});

test('webhook: public routes skip signature verification', async (t) => {
  const { url } = await start(t, {
    routes: {
      'GET /health': { public: true, handler: () => ({ status: 'ok' }) },
      'POST /webhook': echoRoute['POST /webhook'],
    },
  });
  const health = await fetch(`${url}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  // non-public routes still require the signature
  const res = await post(url, '{}');
  assert.equal(res.status, 401);
});

test('webhook: oversized bodies return 413', async (t) => {
  const { url } = await start(t, { routes: echoRoute, maxBodyBytes: 16 });
  const payload = JSON.stringify({ message: 'x'.repeat(100) });
  const res = await post(url, payload, signPayload(SECRET, payload));
  assert.equal(res.status, 413);
});

test('webhook: custom signature header', async (t) => {
  const { url } = await start(t, { routes: echoRoute, signatureHeader: 'x-hub-signature-256' });
  const payload = JSON.stringify({ message: 'hi' });
  const sig = signPayload(SECRET, payload);

  const wrongHeader = await post(url, payload, sig);
  assert.equal(wrongHeader.status, 401);

  const rightHeader = await post(url, payload, undefined, { 'x-hub-signature-256': sig });
  assert.equal(rightHeader.status, 200);
});

test('webhook: handler errors map to 400/500 without leaking internals', async (t) => {
  const { url } = await start(t, {
    routes: {
      'POST /webhook': async ({ path }) => {
        if (path === '/webhook') throw new ValidationError('field x is required');
      },
      'POST /boom': async () => { throw new Error('database password=hunter2'); },
    },
  });

  const bad = await post(url, '{}', signPayload(SECRET, '{}'));
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'field x is required' });

  const payload = '{}';
  const boom = await fetch(`${url}/boom`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature-256': signPayload(SECRET, payload) },
    body: payload,
  });
  assert.equal(boom.status, 500);
  const text = await boom.text();
  assert.deepEqual(JSON.parse(text), { error: 'internal server error' });
  assert.ok(!text.includes('hunter2'));
});

test('webhook: plain-text bodies and string handler results', async (t) => {
  const { url } = await start(t, { routes: { 'POST /webhook': ({ body }) => `got:${body}` } });
  const payload = 'hello plain text';
  const res = await post(url, payload, signPayload(SECRET, payload), { 'content-type': 'text/plain' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'got:hello plain text');
});
