/**
 * config.js - environment loading and validation.
 *
 * - `parseEnv` implements a tiny, dependency-free .env parser.
 * - `loadConfig` merges `.env` + `process.env`, validates required keys and
 *   returns a frozen config object.
 *
 * SECURITY: configuration values are never logged or included in error
 * messages. Errors only mention key *names* and the rule that failed.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigError } from './errors.js';

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Parse a .env file body into a plain object.
 *
 * Supported syntax:
 *   KEY=value            bare value
 *   KEY="quoted value"   double quotes: supports \n \r \t \\ \" escapes
 *   KEY='quoted value'   single quotes: literal, no escapes
 *   export KEY=value     optional `export` prefix
 *   # comment            full-line comments
 *   KEY=value # trailing inline comment (only for unquoted values)
 *
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseEnv(text) {
  /** @type {Record<string, string>} */
  const out = {};
  if (typeof text !== 'string') return out;

  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;

    const withoutExport = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eq = withoutExport.indexOf('=');
    if (eq === -1) continue;

    const key = withoutExport.slice(0, eq).trim();
    if (!KEY_RE.test(key)) continue;

    let value = withoutExport.slice(eq + 1).trim();
    if (value.startsWith('"')) {
      const end = findClosingQuote(value, '"');
      const inner = end === -1 ? value.slice(1) : value.slice(1, end);
      value = unescapeDoubleQuoted(inner);
    } else if (value.startsWith("'")) {
      const end = findClosingQuote(value, "'");
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else {
      // Strip an unquoted trailing comment: `value # note`
      const hash = value.search(/\s#/);
      if (hash !== -1) value = value.slice(0, hash);
      value = value.trim();
    }
    out[key] = value;
  }
  return out;
}

function findClosingQuote(value, quote) {
  for (let i = 1; i < value.length; i++) {
    if (value[i] === quote && value[i - 1] !== '\\') return i;
  }
  return -1;
}

function unescapeDoubleQuoted(inner) {
  return inner.replace(/\\([nrt\\"])/g, (_, ch) => ({ n: '\n', r: '\r', t: '\t', '\\': '\\', '"': '"' })[ch]);
}

/**
 * Read and parse a .env file. Returns {} when the file does not exist.
 * @param {string} filePath
 * @returns {Record<string, string>}
 */
export function loadEnvFile(filePath = '.env') {
  const abs = resolve(filePath);
  if (!existsSync(abs)) return {};
  return parseEnv(readFileSync(abs, 'utf8'));
}

/**
 * A field definition used by `validateConfig`.
 * @typedef {object} FieldSpec
 * @property {boolean} [required]
 * @property {string} [default]
 * @property {(value: string) => string|number|boolean} [coerce]
 * @property {(value: string) => boolean} [validate]
 * @property {string} [hint] human-readable rule description (never contains a value)
 * @property {boolean} [secret] mark as sensitive
 */

/** Default schema used by `loadConfig`. */
export const defaultSchema = Object.freeze({
  API_BASE_URL: { required: true, hint: 'must be an http(s) URL' },
  WEBHOOK_SECRET: { required: true, secret: true, hint: 'must be at least 16 characters' },
  BOT_PREFIX: { default: '!' },
  LOG_LEVEL: { default: 'info', validate: (v) => ['debug', 'info', 'warn', 'error'].includes(v), hint: 'one of debug|info|warn|error' },
  LOG_FORMAT: { default: 'text', validate: (v) => ['text', 'json'].includes(v), hint: 'text or json' },
  API_TIMEOUT_MS: { default: '10000', coerce: Number, validate: (v) => Number.isFinite(Number(v)) && Number(v) > 0, hint: 'positive number' },
  API_MAX_RETRIES: { default: '3', coerce: Number, validate: (v) => Number.isInteger(Number(v)) && Number(v) >= 0, hint: 'non-negative integer' },
  PORT: { default: '3000', coerce: Number, validate: (v) => Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) < 65536, hint: '0-65535' },
});

/** Extra per-field checks applied by `validateConfig` when no `validate` is given. */
function builtinValidate(key, value) {
  if (key.endsWith('_URL') || key === 'API_BASE_URL') {
    try {
      const u = new URL(value);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }
  if (key === 'WEBHOOK_SECRET') return value.length >= 16;
  return true;
}

/**
 * Validate an environment object against a schema.
 *
 * @param {Record<string, string|undefined>} env
 * @param {Record<string, FieldSpec>} [schema]
 * @returns {Readonly<Record<string, any>>}
 * @throws {ConfigError} listing missing/invalid key names only
 */
export function validateConfig(env = {}, schema = defaultSchema) {
  const missing = [];
  const invalid = [];
  /** @type {Record<string, any>} */
  const result = {};

  for (const [key, spec] of Object.entries(schema)) {
    const raw = env[key];
    const hasValue = raw !== undefined && raw !== null && String(raw) !== '';

    if (!hasValue) {
      if (spec.default !== undefined) {
        result[key] = spec.coerce ? spec.coerce(spec.default) : spec.default;
        continue;
      }
      if (spec.required) missing.push(key);
      continue;
    }

    const value = String(raw);
    const okShape = spec.validate ? spec.validate(value) : builtinValidate(key, value);
    if (!okShape) {
      invalid.push({ key, hint: spec.hint ?? 'invalid value' });
      continue;
    }
    result[key] = spec.coerce ? spec.coerce(value) : value;
  }

  if (missing.length || invalid.length) {
    const parts = [];
    if (missing.length) parts.push(`missing required: ${missing.join(', ')}`);
    if (invalid.length) parts.push(`invalid: ${invalid.map((i) => `${i.key} (${i.hint})`).join(', ')}`);
    throw new ConfigError(`Invalid configuration - ${parts.join('; ')}`, {
      details: { missing, invalid: invalid.map((i) => i.key) },
    });
  }

  return Object.freeze(result);
}

/**
 * Load configuration from `.env` (optional) merged with `process.env`.
 * Values from `env` win over the file, which wins over defaults.
 *
 * @param {object} [options]
 * @param {string} [options.envFile] path to .env, pass null to skip
 * @param {Record<string, string|undefined>} [options.env]
 * @param {Record<string, FieldSpec>} [options.schema]
 * @returns {Readonly<Record<string, any>>}
 */
export function loadConfig({ envFile = '.env', env = process.env, schema = defaultSchema } = {}) {
  const fromFile = envFile ? loadEnvFile(envFile) : {};
  const merged = { ...fromFile, ...stripUndefined(env) };
  return validateConfig(merged, schema);
}

function stripUndefined(obj) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(obj ?? {})) if (v !== undefined) out[k] = v;
  return out;
}

/**
 * Return a log-safe description of a config object: key names and whether a
 * secret value is present - never the values themselves.
 *
 * @param {Record<string, any>} config
 * @param {Record<string, FieldSpec>} [schema]
 * @returns {Record<string, string>}
 */
export function describeConfig(config, schema = defaultSchema) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const key of Object.keys(config)) {
    if (schema[key]?.secret) out[key] = config[key] ? '[set]' : '[unset]';
    else out[key] = String(config[key]);
  }
  return out;
}

export default { parseEnv, loadEnvFile, validateConfig, loadConfig, describeConfig, defaultSchema };
