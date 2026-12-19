/**
 * logger.js - dependency-free structured logger.
 *
 * Features:
 *  - levels: debug < info < warn < error (+ `silent`)
 *  - plain-text or JSON-lines output (`format: 'json'`)
 *  - child loggers with bound context
 *  - automatic redaction of sensitive keys
 *
 * SECURITY: any object key matching `redactPattern` (default
 * /token|secret|key|password/i) has its value replaced with "[REDACTED]".
 * Redaction is recursive and cycle-safe. Never pass raw secrets as the
 * message string - only keys are inspected.
 */

export const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });
export const DEFAULT_REDACT_PATTERN = /token|secret|key|password/i;
export const REDACTED = '[REDACTED]';

/** @typedef {'debug'|'info'|'warn'|'error'|'silent'} LogLevel */

/**
 * Convert an Error into a plain, JSON-safe object (no stack by default).
 * @param {Error} err
 * @returns {Record<string, unknown>}
 */
export function serializeError(err) {
  if (!(err instanceof Error)) return { value: String(err) };
  /** @type {Record<string, unknown>} */
  const out = { name: err.name, message: err.message };
  if ('code' in err && err.code !== undefined) out.code = err.code;
  if ('status' in err && err.status !== undefined) out.status = err.status;
  if ('retryAfter' in err && err.retryAfter !== undefined) out.retryAfter = err.retryAfter;
  if ('details' in err && err.details !== undefined) out.details = err.details;
  if (err.cause instanceof Error) out.cause = { name: err.cause.name, message: err.cause.message };
  return out;
}

/**
 * Recursively redact sensitive keys.
 *
 * @param {unknown} value
 * @param {object} [options]
 * @param {RegExp} [options.pattern]
 * @param {WeakSet<object>} [options.seen] internal cycle guard
 * @returns {unknown}
 */
export function redact(value, { pattern = DEFAULT_REDACT_PATTERN, seen = new WeakSet() } = {}) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Error) return redact(serializeError(value), { pattern, seen });
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) return value.map((v) => redact(v, { pattern, seen }));

  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of value) out[String(k)] = pattern.test(String(k)) ? REDACTED : redact(v, { pattern, seen });
    return out;
  }
  if (value instanceof Set) return [...value].map((v) => redact(v, { pattern, seen }));

  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = pattern.test(k) ? REDACTED : redact(v, { pattern, seen });
  }
  return out;
}

/** Pad a level name to a fixed width for aligned text output. */
function padLevel(level) {
  return level.toUpperCase().padEnd(5, ' ');
}

/**
 * @typedef {object} LoggerOptions
 * @property {LogLevel} [level] minimum level to emit
 * @property {'text'|'json'} [format]
 * @property {{write: (chunk: string) => void}} [stream] destination (stdout by default)
 * @property {{write: (chunk: string) => void}} [errorStream] used for warn/error in text mode
 * @property {RegExp} [redactPattern]
 * @property {() => Date} [now] injectable clock (tests)
 * @property {Record<string, unknown>} [context] fields merged into every entry
 */

/**
 * Create a logger.
 * @param {LoggerOptions} [options]
 */
export function createLogger({
  level = 'info',
  format = 'text',
  stream = process.stdout,
  errorStream = process.stderr,
  redactPattern = DEFAULT_REDACT_PATTERN,
  now = () => new Date(),
  context = {},
} = {}) {
  if (!(level in LEVELS)) throw new TypeError(`Unknown log level: ${level}`);
  if (format !== 'text' && format !== 'json') throw new TypeError(`Unknown log format: ${format}`);

  const threshold = LEVELS[level];

  function emit(lvl, message, meta, boundContext) {
    if (LEVELS[lvl] < threshold) return;
    const time = now().toISOString();
    const merged = { ...boundContext, ...(meta ?? {}) };
    const safe = redact(merged, { pattern: redactPattern });

    if (format === 'json') {
      const entry = { time, level: lvl, msg: String(message), ...(safe ?? {}) };
      stream.write(`${JSON.stringify(entry)}\n`);
      return;
    }

    const extra = safe && Object.keys(safe).length ? ` ${JSON.stringify(safe)}` : '';
    const line = `${time} ${padLevel(lvl)} ${message}${extra}\n`;
    (lvl === 'warn' || lvl === 'error' ? errorStream : stream).write(line);
  }

  const logger = {
    level,
    format,
    debug: (msg, meta) => emit('debug', msg, meta, context),
    info: (msg, meta) => emit('info', msg, meta, context),
    warn: (msg, meta) => emit('warn', msg, meta, context),
    error: (msg, meta) => emit('error', msg, meta, context),
    /**
     * Create a child logger with extra bound context.
     * @param {Record<string, unknown>} extra
     */
    child(extra = {}) {
      return createLogger({ level, format, stream, errorStream, redactPattern, now, context: { ...context, ...extra } });
    },
    /** Return true when the level would be emitted. */
    isEnabled(lvl) {
      return LEVELS[lvl] >= threshold;
    },
  };
  return Object.freeze(logger);
}

/** Shared default logger (info level, text format). */
export const logger = createLogger();

export default logger;
