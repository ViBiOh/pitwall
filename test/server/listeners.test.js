import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLatestGate } from '../../src/server/latest.js';
import { createListeners } from '../../src/server/listeners.js';

test('listeners get every emit until they unsubscribe or the set is cleared', () => {
  /** @type {import('../../src/server/listeners.js').Listeners<[number]>} */
  const listeners = createListeners();
  /** @type {string[]} */
  const seen = [];
  const offFirst = listeners.add((value) => seen.push(`first ${value}`));
  listeners.add((value) => seen.push(`second ${value}`));
  assert.equal(listeners.size, 2);
  listeners.emit(1);
  offFirst();
  listeners.emit(2);
  assert.deepEqual(seen, ['first 1', 'second 1', 'second 2']);
  listeners.clear();
  listeners.emit(3);
  assert.equal(listeners.size, 0);
  assert.equal(seen.length, 3);
});

test('a listener removed during an emit is not called by it', () => {
  /** @type {import('../../src/server/listeners.js').Listeners<[]>} */
  const listeners = createListeners();
  /** @type {string[]} */
  const seen = [];
  /** @type {() => void} */
  let offSecond = () => {};
  listeners.add(() => {
    seen.push('first');
    offSecond();
  });
  offSecond = /** @type {() => void} */ (listeners.add(() => seen.push('second')));
  listeners.emit();
  assert.deepEqual(seen, ['first']);
});

test('a latest gate is current until a newer call begins', () => {
  const begin = createLatestGate();
  const first = begin();
  assert.equal(first(), true);
  const second = begin();
  assert.equal(first(), false);
  assert.equal(second(), true);
});
