import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInputQueue } from '../../src/server/input-queue.js';

test('items pushed before and after iteration start arrive in order', async () => {
  const queue = createInputQueue();
  queue.push(1);
  const iterator = queue.iterable[Symbol.asyncIterator]();
  assert.deepEqual(await iterator.next(), { value: 1, done: false });
  const waiting = iterator.next();
  queue.push(2);
  assert.deepEqual(await waiting, { value: 2, done: false });
});

test('close drains remaining items then ends, and wakes a waiting consumer', async () => {
  const queue = createInputQueue();
  const iterator = queue.iterable[Symbol.asyncIterator]();
  const waiting = iterator.next();
  queue.close();
  assert.equal((await waiting).done, true);

  const second = createInputQueue();
  second.push('a');
  second.close();
  const collected = [];
  for await (const item of second.iterable) {
    collected.push(item);
  }
  assert.deepEqual(collected, ['a']);
});

test('pushing after close throws', () => {
  const queue = createInputQueue();
  queue.close();
  assert.throws(() => queue.push(1), /closed/);
});

test('fail delivers what was pushed, then throws the error to the consumer', async () => {
  const queue = createInputQueue();
  queue.push('a');
  const boom = new Error('boom');
  queue.fail(boom);
  const iterator = queue.iterable[Symbol.asyncIterator]();
  assert.deepEqual(await iterator.next(), { value: 'a', done: false });
  await assert.rejects(iterator.next(), boom);
  assert.equal((await iterator.next()).done, true);
});

test('fail wakes a waiting consumer and refuses later pushes', async () => {
  const queue = createInputQueue();
  const iterator = queue.iterable[Symbol.asyncIterator]();
  const waiting = iterator.next();
  const boom = new Error('boom');
  queue.fail(boom);
  await assert.rejects(waiting, boom);
  assert.throws(() => queue.push(1), /closed/);
});

test('fail after close changes nothing', async () => {
  const queue = createInputQueue();
  queue.close();
  queue.fail(new Error('late'));
  assert.equal((await queue.iterable[Symbol.asyncIterator]().next()).done, true);
});
