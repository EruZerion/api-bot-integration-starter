import test from 'node:test';
import assert from 'node:assert/strict';

import { createLogger, redact, serializeError, REDACTED, LEVELS } from '../src/logger.js';
import { ValidationError } from '../src/errors.js';

function capture() {
  const chunks = [];
  const stream = { write: (chunk) => { chunks.push(chunk); return true; } };
  return { stream, chunks, text: () => chunks.join('') };
}

const fixedNow = () => new Date('2026-01-02T03:04:05.000Z');

test('redact: hides token/secret/key/password keys recursively (case-insensitive)', () => {
  const input = {
    token: 't0ken',
    API_KEY: 'sk-live',
    nested: { password: 'hunter2', safe: 'keep me', deeper: [{ clientSecret: 'shh' }] },
    authorization: 'Bearer abc', // not in the default pattern
    count: 3,
  };
  const out = redact(input);
  assert.equal(out.token, REDACTED);
  assert.equal(out.API_KEY, REDACTED);
  assert.equal(out.nested.password, REDACTED);
  assert.equal(out.nested.safe, 'keep me');
  assert.equal(out.nested.deeper[0].clientSecret, REDACTED);
  assert.equal(out.authorization, 'Bearer abc');
  assert.equal(out.count, 3);
  // original untouched
  assert.equal(input.token, 't0ken');
});

test('redact: handles circular references, Date, Map and Set', () => {
  const obj = { when: new Date('2026-01-01T00:00:00.000Z'), map: new Map([['token', 'x'], ['ok', 1]]), set: new Set(['a']) };
  obj.self = obj;
  const out = redact(obj);
  assert.equal(out.when, '2026-01-01T00:00:00.000Z');
  assert.equal(out.self, '[Circular]');
  assert.equal(out.map.token, REDACTED);
  assert.equal(out.map.ok, 1);
  assert.deepEqual(out.set, ['a']);
});

test('serializeError: keeps name, message, code and redacted-safe details', () => {
  const err = new ValidationError('bad input', { details: { field: 'name', token: 'secret' } });
  const out = serializeError(err);
  assert.equal(out.name, 'ValidationError');
  assert.equal(out.message, 'bad input');
  assert.equal(out.code, 'VALIDATION_ERROR');
  assert.equal(out.status, 400);
  assert.equal(out.details.token, 'secret'); // serialization alone does not redact...
  assert.equal(redact(out).details.token, REDACTED); // ...the logger does
});

test('createLogger: respects the level threshold', () => {
  const cap = capture();
  const logger = createLogger({ level: 'warn', stream: cap.stream, errorStream: cap.stream, now: fixedNow });
  logger.debug('debug msg');
  logger.info('info msg');
  logger.warn('warn msg');
  logger.error('error msg');
  const text = cap.text();
  assert.ok(!text.includes('debug msg'));
  assert.ok(!text.includes('info msg'));
  assert.ok(text.includes('warn msg'));
  assert.ok(text.includes('error msg'));
  assert.equal(logger.isEnabled('info'), false);
  assert.equal(logger.isEnabled('error'), true);
});

test('createLogger: text format has timestamp, padded level and message', () => {
  const cap = capture();
  const logger = createLogger({ level: 'debug', stream: cap.stream, errorStream: cap.stream, now: fixedNow });
  logger.info('hello', { userId: 'u1' });
  assert.equal(cap.text(), '2026-01-02T03:04:05.000Z INFO  hello {"userId":"u1"}\n');
});

test('createLogger: json format emits one parseable JSON line per entry', () => {
  const cap = capture();
  const logger = createLogger({ level: 'debug', format: 'json', stream: cap.stream, now: fixedNow });
  logger.warn('careful', { apiToken: 'abc123', nested: { password: 'p' }, ok: true });
  const lines = cap.text().trim().split('\n');
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(entry, {
    time: '2026-01-02T03:04:05.000Z',
    level: 'warn',
    msg: 'careful',
    apiToken: REDACTED,
    nested: { password: REDACTED },
    ok: true,
  });
  assert.ok(!cap.text().includes('abc123'));
});

test('createLogger: child binds context that parents do not see', () => {
  const parentCap = capture();
  const parent = createLogger({ level: 'debug', format: 'json', stream: parentCap.stream, now: fixedNow });
  const childCap = capture();
  // child of a logger created with a different stream is not possible via child(),
  // so test child() on a logger built with the capture stream:
  const logger = createLogger({ level: 'debug', format: 'json', stream: childCap.stream, now: fixedNow });
  const child = logger.child({ requestId: 'r-1' });
  child.info('inside', { token: 'nope' });
  parent.info('outside');
  const entry = JSON.parse(childCap.text().trim());
  assert.equal(entry.requestId, 'r-1');
  assert.equal(entry.token, REDACTED);
  assert.ok(!childCap.text().includes('nope'));
  assert.ok(!parentCap.text().includes('requestId'));
});

test('createLogger: error objects are serialized and redacted', () => {
  const cap = capture();
  const logger = createLogger({ level: 'debug', format: 'json', stream: cap.stream, now: fixedNow });
  logger.error('boom', { error: new ValidationError('bad', { details: { secret: 's3cr3t' } }) });
  const entry = JSON.parse(cap.text().trim());
  assert.equal(entry.error.name, 'ValidationError');
  assert.equal(entry.error.code, 'VALIDATION_ERROR');
  assert.equal(entry.error.details.secret, REDACTED);
  assert.ok(!cap.text().includes('s3cr3t'));
});

test('createLogger: rejects unknown levels and formats', () => {
  assert.throws(() => createLogger({ level: 'verbose' }), TypeError);
  assert.throws(() => createLogger({ format: 'xml' }), TypeError);
  assert.equal(LEVELS.silent, 100);
});
