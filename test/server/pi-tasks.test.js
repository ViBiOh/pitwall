import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TASKS } from '../../src/server/constants.js';
import { createPiTaskTracker, SUBAGENTS_WIDGET } from '../../src/server/pi-tasks.js';

/**
 * @param {unknown[]} runs
 * @param {Record<string, unknown>} [snapshot]
 */
const widget = (runs, snapshot = {}) => ({
  type: 'extension_ui_request',
  method: 'setWidget',
  widgetKey: SUBAGENTS_WIDGET,
  widgetLines: [
    `PI_SUBAGENT_ASYNC_JSON:${JSON.stringify({
      kind: 'pi-subagents.async-status-snapshot',
      version: 1,
      runs,
      ...snapshot,
    })}`,
  ],
});

const REVIEWER = {
  id: 'run-1',
  kind: 'subagent',
  label: 'reviewer',
  state: 'running',
  activity: { currentTool: 'read', toolCount: 3, turnCount: 1 },
};

test('the background runs of pi-subagents become tasks, live ones only', () => {
  const clock = { now: 1_000 };
  const tracker = createPiTaskTracker({ now: () => clock.now });
  const runs = [
    REVIEWER,
    {
      id: 'run-2',
      kind: 'workflow',
      label: 'review, fix',
      state: 'queued',
      children: [
        { id: 's1', kind: 'step', state: 'complete', progressText: 'done' },
        { id: 's2', kind: 'step', state: 'running', progressText: 'fixing tests' },
      ],
    },
    { id: 'run-3', label: 'paused one', state: 'paused' },
    { id: 'run-4', label: 'finished', state: 'complete' },
    { id: 'bad id; rm', label: 'x', state: 'running' },
    { id: 'run-1', label: 'duplicate', state: 'running' },
  ];
  assert.deepEqual(tracker.apply(widget(runs)), [
    {
      taskId: 'run-1',
      kind: 'subagent',
      description: 'reviewer',
      status: 'running',
      startedAt: 1_000,
      lastProgress: 'read, 3 tools, 1 turn',
    },
    {
      taskId: 'run-2',
      kind: 'workflow',
      description: 'review, fix',
      status: 'pending',
      startedAt: 1_000,
      lastProgress: 'fixing tests',
    },
    {
      taskId: 'run-3',
      kind: 'subagent',
      description: 'paused one',
      status: 'paused',
      startedAt: 1_000,
      lastProgress: null,
    },
  ]);

  clock.now = 2_000;
  assert.equal(tracker.apply(widget(runs)), null, 'the same list is not published again');
  const [first] = /** @type {import('../../src/protocol.js').BackgroundTask[]} */ (
    tracker.apply(widget([{ ...REVIEWER, activity: { toolCount: 4 } }]))
  );
  assert.deepEqual([first.startedAt, first.lastProgress], [1_000, '4 tools']);
  assert.deepEqual(tracker.apply({ ...widget([]), widgetLines: undefined }), []);
  assert.equal(tracker.apply({ ...widget([]), widgetLines: undefined }), null);
  assert.equal(tracker.apply(widget([REVIEWER]))?.[0].startedAt, 2_000, 'a run seen again is new');
});

test('other widgets and snapshots pitwall does not know are left alone', () => {
  const tracker = createPiTaskTracker({ now: () => 0 });
  tracker.apply(widget([REVIEWER]));
  /** @type {Record<string, [Record<string, unknown>, unknown[] | null]>} */
  const cases = {
    'another widget': [{ ...widget([REVIEWER]), widgetKey: 'status' }, null],
    'a line without the prefix': [{ ...widget([]), widgetLines: ['{}'] }, []],
  };
  for (const [name, [request, expected]] of Object.entries(cases)) {
    assert.deepEqual(tracker.apply(request), expected, name);
  }
  const fresh = createPiTaskTracker({ now: () => 0 });
  const unknown = {
    'broken JSON': { ...widget([]), widgetLines: ['PI_SUBAGENT_ASYNC_JSON:{'] },
    'another kind': widget([REVIEWER], { kind: 'other' }),
    'another version': widget([REVIEWER], { version: 2 }),
  };
  for (const [name, request] of Object.entries(unknown)) {
    assert.equal(fresh.apply(request), null, name);
  }
});

test('at most MAX_TASKS runs are listed', () => {
  const tracker = createPiTaskTracker({ now: () => 0 });
  const runs = Array.from({ length: MAX_TASKS + 5 }, (_run, index) => ({
    ...REVIEWER,
    id: `run-${index}`,
  }));
  assert.equal(tracker.apply(widget(runs))?.length, MAX_TASKS);
});
