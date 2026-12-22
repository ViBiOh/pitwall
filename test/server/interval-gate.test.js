import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIntervalGate, retryAfterSeconds } from '../../src/server/interval-gate.js';

test('a key is claimed once per interval and the refusal says when to retry', () => {
  let clock = 10_000;
  const gate = createIntervalGate({ minMs: 5_000, now: () => clock, message: 'too soon' });
  gate.claim('alpha');
  gate.claim('beta');
  clock += 1_500;
  assert.throws(() => gate.claim('alpha'), {
    code: 'rate_limited',
    message: 'too soon',
    retryAfterSeconds: 4,
  });
  clock += 3_500;
  gate.claim('alpha');
});

test('with a cap the oldest key is forgotten', () => {
  const gate = createIntervalGate({ minMs: 5_000, maxEntries: 2, now: () => 1, message: 'x' });
  gate.claim('a1');
  gate.claim('b2');
  gate.claim('c3');
  gate.claim('a1');
  assert.throws(() => gate.claim('c3'));
});

test('the wait is rounded up to whole seconds', () => {
  assert.equal(retryAfterSeconds(1), 1);
  assert.equal(retryAfterSeconds(1_000), 1);
  assert.equal(retryAfterSeconds(1_001), 2);
});
