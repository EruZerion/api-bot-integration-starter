import test from 'node:test';
import assert from 'node:assert/strict';

import { TokenBucket } from '../src/api/rateLimit.js';

/** Deterministic clock + sleep pair for tests. */
function fakeClock(start = 0) {
  let t = start;
  const sleeps = [];
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
    sleeps,
    sleep: async (ms) => { sleeps.push(ms); t += ms; },
  };
}

test('TokenBucket: burst capacity is enforced', () => {
  const clock = fakeClock();
  const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 1, now: clock.now, sleep: clock.sleep });
  assert.equal(bucket.tryTake(), true);
  assert.equal(bucket.tryTake(), true);
  assert.equal(bucket.tryTake(), false);
});

test('TokenBucket: tokens refill over time and cap at capacity', () => {
  const clock = fakeClock();
  const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 1, now: clock.now, sleep: clock.sleep });
  bucket.tryTake(2);

  assert.equal(bucket.waitTimeMs(), 1000);
  clock.advance(500);
  assert.equal(Math.round(bucket.waitTimeMs()), 500);
  assert.equal(bucket.tryTake(), false); // only half a token

  clock.advance(500);
  assert.equal(bucket.tryTake(), true); // one full token

  clock.advance(60_000);
  assert.equal(bucket.available, 2); // capped
});

test('TokenBucket: acquire waits just long enough', async () => {
  const clock = fakeClock();
  const bucket = new TokenBucket({ capacity: 1, refillPerSecond: 2, initialTokens: 0, now: clock.now, sleep: clock.sleep });
  const waited = await bucket.acquire();
  assert.equal(waited, 500);
  assert.deepEqual(clock.sleeps, [500]);
  assert.equal(bucket.tryTake(), false);
});

test('TokenBucket: cost larger than capacity can never be satisfied', async () => {
  const clock = fakeClock();
  const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 1, now: clock.now, sleep: clock.sleep });
  assert.equal(bucket.waitTimeMs(3), Infinity);
  await assert.rejects(() => bucket.acquire(3), RangeError);
});

test('TokenBucket: zero refill rate never refills', () => {
  const clock = fakeClock();
  const bucket = new TokenBucket({ capacity: 1, refillPerSecond: 0, initialTokens: 0, now: clock.now });
  clock.advance(10_000);
  assert.equal(bucket.available, 0);
  assert.equal(bucket.waitTimeMs(), Infinity);
});

test('TokenBucket: reset refills the bucket', () => {
  const clock = fakeClock();
  const bucket = new TokenBucket({ capacity: 3, refillPerSecond: 1, now: clock.now });
  bucket.tryTake(3);
  bucket.reset();
  assert.equal(bucket.available, 3);
});

test('TokenBucket: validates constructor and cost arguments', () => {
  assert.throws(() => new TokenBucket({ capacity: 0 }), RangeError);
  assert.throws(() => new TokenBucket({ refillPerSecond: -1 }), RangeError);
  const bucket = new TokenBucket({ capacity: 1 });
  assert.throws(() => bucket.tryTake(0), RangeError);
});
