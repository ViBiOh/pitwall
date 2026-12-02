import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TASKS, TASK_TEXT_MAX_CHARS } from '../../src/server/constants.js';
import { createTaskTracker } from '../../src/server/tasks.js';
import { backgroundTasks, system } from '../helpers/sdk-fixtures.js';

/** @param {{now?: () => number}} [options] */
function setup({ now = () => 100 } = {}) {
  const tracker = createTaskTracker({ now });
  return {
    tracker,
    /** @param {Parameters<typeof backgroundTasks>[0]} tasks */
    level: (tasks) => tracker.apply(/** @type {any} */ (backgroundTasks(tasks))),
    /** @param {object} fields */
    progress: (fields) =>
      tracker.apply(/** @type {any} */ (system({ subtype: 'task_progress', ...fields }))),
    /** @param {object} fields */
    updated: (fields) =>
      tracker.apply(/** @type {any} */ (system({ subtype: 'task_updated', ...fields }))),
  };
}

test('task types map onto display kinds', () => {
  const cases = {
    local_bash: 'shell',
    local_agent: 'subagent',
    remote_agent: 'subagent',
    in_process_teammate: 'subagent',
    local_workflow: 'workflow',
    monitor_mcp: 'monitor',
    monitor_ws: 'monitor',
    mcp_task: 'monitor',
    something_new: 'other',
  };
  for (const [type, kind] of Object.entries(cases)) {
    const { level } = setup();
    assert.equal(level([{ id: 'a', type }])?.[0].kind, kind, type);
  }
});

test('the level message replaces the set and ambient tasks are left out', () => {
  const { level } = setup();
  assert.deepEqual(
    level([{ id: 'a' }, { id: 'b', ambient: true }, { id: 'c' }])?.map(({ taskId }) => taskId),
    ['a', 'c'],
  );
  assert.deepEqual(
    level([{ id: 'c' }])?.map(({ taskId }) => taskId),
    ['c'],
  );
  assert.deepEqual(level([]), []);
});

test('a level that changes nothing visible reports nothing', () => {
  const { level, progress } = setup();
  assert.equal(level([]), null);
  level([{ id: 'a' }]);
  assert.equal(level([{ id: 'a' }]), null);
  assert.equal(progress({ task_id: 'zzz', summary: 'unknown task' }), null);
});

test('a task keeps its start time and progress across levels', () => {
  let clock = 100;
  const { level, progress } = setup({ now: () => clock });
  level([{ id: 'a', runId: 'r1' }]);
  clock = 200;
  progress({ task_id: 'a', run_id: 'r1', summary: 'compiling' });
  clock = 300;
  const [task] = level([{ id: 'a', runId: 'r1' }, { id: 'b' }]) ?? [];
  assert.deepEqual([task.startedAt, task.lastProgress], [100, 'compiling']);
});

test('a resumed task is a new run with a fresh state', () => {
  let clock = 100;
  const { level, progress } = setup({ now: () => clock });
  level([{ id: 'a', runId: 'r1' }]);
  progress({ task_id: 'a', run_id: 'r1', summary: 'first run' });
  clock = 500;
  const [task] = level([{ id: 'a', runId: 'r2' }]) ?? [];
  assert.deepEqual([task.startedAt, task.lastProgress], [500, null]);
});

test('progress and updates only refine the listed run of a task', () => {
  const { level, progress, updated } = setup();
  level([{ id: 'a', runId: 'r2' }]);
  assert.equal(progress({ task_id: 'a', run_id: 'r1', summary: 'late frame' }), null);
  assert.equal(progress({ task_id: 'a', run_id: 'r2', summary: '' }), null);
  assert.equal(
    progress({ task_id: 'a', run_id: 'r2', summary: 'working' })?.[0].lastProgress,
    'working',
  );
  assert.equal(updated({ task_id: 'a', run_id: 'r1', patch: { status: 'paused' } }), null);
  assert.equal(
    updated({ task_id: 'a', run_id: 'r2', patch: { status: 'paused' } })?.[0].status,
    'paused',
  );
});

test('updates change a live status or description, never membership', () => {
  const cases = {
    paused: [{ status: 'paused' }, ['paused', 'sleep 60']],
    pending: [{ status: 'pending' }, ['pending', 'sleep 60']],
    'same status': [{ status: 'running' }, null],
    'description only': [{ description: 'renamed' }, ['running', 'renamed']],
  };
  for (const [name, [patch, expected]] of Object.entries(cases)) {
    const { level, updated } = setup();
    level([{ id: 'a' }]);
    const [task] = updated({ task_id: 'a', patch }) ?? [];
    assert.deepEqual(task ? [task.status, task.description] : null, expected, name);
  }
});

test('an ended status never removes a task, only the next level does', () => {
  const { level, updated } = setup();
  level([{ id: 'a' }]);
  for (const status of ['completed', 'failed', 'killed']) {
    assert.equal(updated({ task_id: 'a', patch: { status } }), null, status);
  }
  assert.deepEqual(level([]), []);
});

test('text is clamped and the list is capped', () => {
  const { level, progress } = setup();
  const long = 'x'.repeat(TASK_TEXT_MAX_CHARS + 50);
  const [task] = level([{ id: 'a', description: long }]) ?? [];
  assert.equal(task.description.length, TASK_TEXT_MAX_CHARS);
  assert.equal(
    progress({ task_id: 'a', summary: long })?.[0].lastProgress?.length,
    TASK_TEXT_MAX_CHARS,
  );
  const many = Array.from({ length: MAX_TASKS + 10 }, (_item, i) => ({ id: `t${i}` }));
  assert.equal(level(many)?.length, MAX_TASKS);
});
