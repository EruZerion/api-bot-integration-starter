import test from 'node:test';
import assert from 'node:assert/strict';

import { parseEnv, validateConfig, describeConfig, loadConfig, defaultSchema } from '../src/config.js';
import { ConfigError } from '../src/errors.js';

test('parseEnv: comments, blank lines, quoted values and export prefix', () => {
  const env = parseEnv(`
# full line comment
API_BASE_URL=http://localhost:3000
export BOT_PREFIX=!
QUOTED="hello world"
SINGLE='literal \\n kept'
INLINE=value # trailing comment
ESCAPED="line1\\nline2"
HASH_ONLY=a#b
EMPTY=
`);
  assert.equal(env.API_BASE_URL, 'http://localhost:3000');
  assert.equal(env.BOT_PREFIX, '!');
  assert.equal(env.QUOTED, 'hello world');
  assert.equal(env.SINGLE, 'literal \\n kept');
  assert.equal(env.INLINE, 'value');
  assert.equal(env.ESCAPED, 'line1\nline2');
  assert.equal(env.HASH_ONLY, 'a#b');
  assert.equal(env.EMPTY, '');
});

test('parseEnv: ignores malformed lines and non-string input', () => {
  const env = parseEnv('not a pair\n1BAD=x\nGOOD=1\n=novalue');
  assert.deepEqual(env, { GOOD: '1' });
  assert.deepEqual(parseEnv(undefined), {});
});

test('validateConfig: applies defaults and coerces numbers', () => {
  const config = validateConfig({ API_BASE_URL: 'http://localhost:3000', WEBHOOK_SECRET: 'x'.repeat(16) });
  assert.equal(config.BOT_PREFIX, '!');
  assert.equal(config.LOG_LEVEL, 'info');
  assert.equal(config.API_TIMEOUT_MS, 10000);
  assert.equal(typeof config.API_TIMEOUT_MS, 'number');
  assert.equal(config.PORT, 3000);
  assert.ok(Object.isFrozen(config));
});

test('validateConfig: missing required keys throw ConfigError with key names only', () => {
  assert.throws(
    () => validateConfig({}),
    (err) => {
      assert.ok(err instanceof ConfigError);
      assert.equal(err.code, 'CONFIG_ERROR');
      assert.match(err.message, /API_BASE_URL/);
      assert.match(err.message, /WEBHOOK_SECRET/);
      return true;
    },
  );
});

test('validateConfig: invalid values are reported by name, never echoed', () => {
  const short = 'short';
  assert.throws(
    () => validateConfig({ API_BASE_URL: 'not-a-url', WEBHOOK_SECRET: short }),
    (err) => {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /API_BASE_URL/);
      assert.match(err.message, /WEBHOOK_SECRET/);
      assert.ok(!err.message.includes(short), 'secret value must not appear in the error');
      assert.ok(!err.message.includes('not-a-url'), 'invalid value must not appear in the error');
      assert.deepEqual(err.details.invalid.sort(), ['API_BASE_URL', 'WEBHOOK_SECRET']);
      return true;
    },
  );
});

test('validateConfig: custom schema', () => {
  const schema = { NAME: { required: true }, SIZE: { default: '2', coerce: Number } };
  const config = validateConfig({ NAME: 'bot' }, schema);
  assert.deepEqual({ ...config }, { NAME: 'bot', SIZE: 2 });
});

test('describeConfig: masks secret fields', () => {
  const config = validateConfig({ API_BASE_URL: 'http://localhost:3000', WEBHOOK_SECRET: 'super-secret-value-123' });
  const described = describeConfig(config, defaultSchema);
  assert.equal(described.WEBHOOK_SECRET, '[set]');
  assert.ok(!JSON.stringify(described).includes('super-secret-value-123'));
  assert.equal(described.API_BASE_URL, 'http://localhost:3000');
});

test('loadConfig: env overrides file values and can skip the .env file', () => {
  const config = loadConfig({
    envFile: null,
    env: { API_BASE_URL: 'http://example.test', WEBHOOK_SECRET: 'another-secret-12345' },
  });
  assert.equal(config.API_BASE_URL, 'http://example.test');
  assert.equal(config.LOG_LEVEL, 'info');
});

test('loadConfig: a missing .env file is not an error', () => {
  const config = loadConfig({
    envFile: 'definitely-does-not-exist.env',
    env: { API_BASE_URL: 'http://example.test', WEBHOOK_SECRET: 'another-secret-12345' },
  });
  assert.equal(config.PORT, 3000);
});
