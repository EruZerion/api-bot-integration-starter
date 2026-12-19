/**
 * api/rateLimit.js - token-bucket rate limiter.
 *
 * The bucket holds at most `capacity` tokens and refills continuously at
 * `refillPerSecond`. Each request consumes `cost` tokens (default 1).
 * `now` and `sleep` are injectable so tests can use a fake clock.
 */

export class TokenBucket {
  /**
   * @param {object} [options]
   * @param {number} [options.capacity] max tokens (burst size)
   * @param {number} [options.refillPerSecond] tokens added per second
   * @param {number} [options.initialTokens] defaults to capacity
   * @param {() => number} [options.now] clock in milliseconds
   * @param {(ms: number) => Promise<void>} [options.sleep]
   */
  constructor({
    capacity = 10,
    refillPerSecond = 1,
    initialTokens,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {}) {
    if (!(capacity > 0)) throw new RangeError('TokenBucket: capacity must be > 0');
    if (!(refillPerSecond >= 0)) throw new RangeError('TokenBucket: refillPerSecond must be >= 0');
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.tokens = Math.min(capacity, initialTokens ?? capacity);
    this.now = now;
    this.sleep = sleep;
    this.lastRefill = now();
  }

  /** Refill based on elapsed time, then return the current token count. */
  #refill() {
    const t = this.now();
    const elapsedMs = Math.max(0, t - this.lastRefill);
    if (elapsedMs > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + (elapsedMs / 1000) * this.refillPerSecond);
      this.lastRefill = t;
    }
    return this.tokens;
  }

  get available() {
    return this.#refill();
  }

  /**
   * Try to consume tokens without waiting.
   * @param {number} [cost]
   * @returns {boolean} whether the tokens were consumed
   */
  tryTake(cost = 1) {
    if (!(cost > 0)) throw new RangeError('TokenBucket: cost must be > 0');
    const available = this.#refill();
    if (available + 1e-9 >= cost) {
      this.tokens = available - cost;
      return true;
    }
    return false;
  }

  /**
   * Milliseconds until `cost` tokens are available (0 if available now).
   * Returns Infinity when cost exceeds capacity.
   * @param {number} [cost]
   * @returns {number}
   */
  waitTimeMs(cost = 1) {
    const available = this.#refill();
    if (available + 1e-9 >= cost) return 0;
    if (cost > this.capacity) return Infinity;
    if (this.refillPerSecond === 0) return Infinity;
    return Math.ceil(((cost - available) / this.refillPerSecond) * 1000);
  }

  /**
   * Consume tokens, waiting (via `sleep`) until they are available.
   * @param {number} [cost]
   * @returns {Promise<number>} total milliseconds waited
   */
  async acquire(cost = 1) {
    let waited = 0;
    for (;;) {
      if (this.tryTake(cost)) return waited;
      const wait = this.waitTimeMs(cost);
      if (!Number.isFinite(wait)) {
        throw new RangeError(`TokenBucket: cannot ever satisfy cost ${cost} with capacity ${this.capacity}`);
      }
      const delay = Math.max(wait, 1);
      await this.sleep(delay);
      waited += delay;
    }
  }

  /** Reset the bucket to full. */
  reset() {
    this.tokens = this.capacity;
    this.lastRefill = this.now();
  }
}

export default TokenBucket;
