import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createTimer } from '../../src/web/js/lib/timer.js';
import { createFakeTimers } from './helpers/fake-net.js';

describe('createTimer', () => {
  it('runs the callback once when the timer fires', () => {
    const fake = createFakeTimers();
    const timer = createTimer(fake.timers);
    let calls = 0;
    timer.start(() => (calls += 1), 10);
    fake.fire((millis) => millis === 10);
    assert.equal(calls, 1);
    assert.equal(fake.pending().length, 0);
  });

  it('replaces the callback that waits', () => {
    const fake = createFakeTimers();
    const timer = createTimer(fake.timers);
    /** @type {string[]} */
    const calls = [];
    timer.start(() => calls.push('first'), 10);
    timer.start(() => calls.push('second'), 20);
    assert.equal(fake.pending().length, 1);
    fake.fire(() => true);
    assert.deepEqual(calls, ['second']);
  });

  it('cancels the callback that waits', () => {
    const fake = createFakeTimers();
    const timer = createTimer(fake.timers);
    timer.start(() => assert.fail('cancelled'), 10);
    timer.cancel();
    timer.cancel();
    assert.equal(fake.pending().length, 0);
  });
});
