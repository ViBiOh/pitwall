import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  backgroundLabel,
  SHOWN_TASK_FIELDS,
  stillRunningLabel,
  taskElapsed,
} from '../../src/web/js/lib/tasks.js';
import { sameRows } from '../../src/web/js/lib/rows.js';
import { task } from './helpers/wire-events.js';

/** @typedef {import('../../src/protocol.js').BackgroundTask} BackgroundTask */

describe('labels', () => {
  it('names the background count', () => {
    assert.equal(backgroundLabel(1), '1 running in background');
    assert.equal(backgroundLabel(3), '3 running in background');
  });

  it('pluralizes the tasks still running', () => {
    assert.equal(stillRunningLabel(1), '1 task still running');
    assert.equal(stillRunningLabel(2), '2 tasks still running');
  });
});

describe('taskElapsed', () => {
  const start = 1_000_000;
  const cases = new Map([
    [0, '0s'],
    [-5000, '0s'],
    [999, '0s'],
    [59_000, '59s'],
    [60_000, '1m 0s'],
    [125_000, '2m 5s'],
    [3_599_000, '59m 59s'],
    [3_600_000, '1h 0m'],
    [3 * 3_600_000 + 20 * 60_000, '3h 20m'],
    [26 * 3_600_000, '1d 2h'],
  ]);
  for (const [elapsed, want] of cases) {
    it(`${elapsed} ms`, () => assert.equal(taskElapsed(start, start + elapsed), want));
  }
});

describe('sameRows of tasks', () => {
  /** @type {Record<string, [BackgroundTask[], BackgroundTask[], boolean]>} */
  const cases = {
    'both empty': [[], [], true],
    'equal copies': [[task()], [task()], true],
    'progress changed': [[task()], [task({ lastProgress: '3 of 9' })], false],
    'status changed': [[task()], [task({ status: 'paused' })], false],
    'description changed': [[task()], [task({ description: 'other' })], false],
    'a task ended': [[task(), task({ taskId: 't2' })], [task()], false],
    'a task started': [[], [task()], false],
    'order changed': [[task(), task({ taskId: 't2' })], [task({ taskId: 't2' }), task()], false],
  };
  for (const [name, [before, after, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(sameRows(before, after, SHOWN_TASK_FIELDS), want));
  }
});
