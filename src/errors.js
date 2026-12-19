/**
 * errors.js - small error hierarchy shared across the project.
 *
 * Every error carries a stable machine-readable `code` and an HTTP-ish
 * `status` so the webhook server and command handler can map errors to
 * responses without string matching.
 */

/** Base application error. */
export class AppError extends Error {
  /**
   * @param {string} message human readable message
   * @param {object} [options]
   * @param {string} [options.code] stable machine code
   * @param {number} [options.status] HTTP status equivalent
   * @param {unknown} [options.cause] original error
   * @param {Record<string, unknown>} [options.details] extra structured data
   */
  constructor(message, { code = 'APP_ERROR', status = 500, cause, details } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
    Error.captureStackTrace?.(this, new.target);
  }

  /** Safe, value-free representation for logs and JSON responses. */
  toJSON() {
    const out = { name: this.name, code: this.code, status: this.status, message: this.message };
    if (this.details !== undefined) out.details = this.details;
    return out;
  }
}

/** Bad input from a user or caller (400). */
export class ValidationError extends AppError {
  /**
   * @param {string} message
   * @param {object} [options]
   * @param {Record<string, unknown>} [options.details]
   */
  constructor(message, { details, cause } = {}) {
    super(message, { code: 'VALIDATION_ERROR', status: 400, details, cause });
  }
}

/** Upstream asked us to slow down (429), optionally with Retry-After seconds. */
export class RateLimitError extends AppError {
  /**
   * @param {string} [message]
   * @param {object} [options]
   * @param {number} [options.retryAfter] seconds to wait before retrying
   * @param {number} [options.status]
   */
  constructor(message = 'Rate limit exceeded', { retryAfter, status = 429, details, cause } = {}) {
    super(message, { code: 'RATE_LIMITED', status, details, cause });
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }

  toJSON() {
    const out = super.toJSON();
    if (this.retryAfter !== undefined) out.retryAfter = this.retryAfter;
    return out;
  }
}

/** Request exceeded its configured timeout (504). */
export class TimeoutError extends AppError {
  /** @param {string} [message] @param {{timeoutMs?: number, cause?: unknown}} [options] */
  constructor(message = 'Request timed out', { timeoutMs, cause } = {}) {
    super(message, { code: 'TIMEOUT', status: 504, cause, details: timeoutMs === undefined ? undefined : { timeoutMs } });
  }
}

/** Missing or malformed configuration (500 - it is our fault, not the caller's). */
export class ConfigError extends AppError {
  /** @param {string} message @param {{details?: Record<string, unknown>}} [options] */
  constructor(message, { details } = {}) {
    super(message, { code: 'CONFIG_ERROR', status: 500, details });
  }
}

export default { AppError, ValidationError, RateLimitError, TimeoutError, ConfigError };
