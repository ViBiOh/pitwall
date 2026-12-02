import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_PLAN_ITEMS, PLAN_TEXT_MAX_CHARS } from '../../src/server/constants.js';
import { createHistory } from '../../src/server/history.js';
import { createNormalizer } from '../../src/server/normalize.js';
import { createProjectRoot } from '../../src/server/project-root.js';
import { createPlanTracker, summarizePlan } from '../../src/server/plan.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { assistantToolUse, toolResult } from '../helpers/sdk-fixtures.js';
import { makeFileTmpDir } from '../helpers/tmp.js';

/** @typedef {import('../../src/protocol.js').PlanItem} PlanItem */
/** @typedef {import('../../src/protocol.js').PlanStatus} PlanStatus */
/** @typedef {[name: string, input: object, outcome?: {isError?: boolean, text?: string, structured?: unknown}]} Call */

// MAX_OPEN_CALLS of plan.js, which is not exported
const OPEN_CALL_LIMIT = 64;

const ROOT = await makeFileTmpDir();
const PROJECT = join(ROOT, 'project');
await mkdir(PROJECT);

/**
 * @param {string} taskId
 * @param {string} content
 * @param {PlanStatus} [status]
 * @param {string | null} [activeForm]
 * @returns {PlanItem}
 */
const item = (taskId, content, status = 'pending', activeForm = null) => ({
  id: taskId,
  content,
  activeForm,
  status,
});

/** @param {string} text */
const created = (text) => ({ text });

/**
 * @param {ReturnType<typeof createPlanTracker>} tracker
 * @param {Call[]} calls
 * @returns {(PlanItem[] | null)[]} what finish answered for each call
 */
function play(tracker, calls) {
  return calls.map(([name, input, outcome = {}], index) => {
    const toolUseId = `call-${index}`;
    tracker.use({ toolUseId, name, input });
    return tracker.finish({
      toolUseId,
      isError: false,
      text: '',
      structured: undefined,
      ...outcome,
    });
  });
}

/** @param {Call[]} calls */
function planAfter(calls) {
  const tracker = createPlanTracker();
  play(tracker, calls);
  return tracker.state();
}

test('TodoWrite replaces the whole list and keeps the positions as ids', () => {
  const long = 'x'.repeat(PLAN_TEXT_MAX_CHARS + 100);
  const clipped = `${'x'.repeat(PLAN_TEXT_MAX_CHARS - 1)}…`;
  const cases = {
    'every field': {
      todos: [
        { content: 'Write', status: 'completed', activeForm: 'Writing' },
        { content: 'Test', status: 'in_progress', activeForm: 'Testing' },
        { content: 'Ship', status: 'pending', activeForm: 'Shipping' },
      ],
      expected: [
        item('0', 'Write', 'completed', 'Writing'),
        item('1', 'Test', 'in_progress', 'Testing'),
        item('2', 'Ship', 'pending', 'Shipping'),
      ],
    },
    'no active form': {
      todos: [{ content: 'Write', status: 'pending' }],
      expected: [item('0', 'Write')],
    },
    'unknown or missing status is pending': {
      todos: [
        { content: 'One', status: 'blocked' },
        { content: 'Two' },
        { content: 'Three', status: 4 },
      ],
      expected: [item('0', 'One'), item('1', 'Two'), item('2', 'Three')],
    },
    'blank and foreign entries are dropped and leave gaps': {
      todos: [
        { content: 'Keep' },
        { content: '   ' },
        'text',
        null,
        [],
        { content: 7 },
        { content: 'Last' },
      ],
      expected: [item('0', 'Keep'), item('6', 'Last')],
    },
    'long text is clipped with an ellipsis': {
      todos: [{ content: long, activeForm: long }],
      expected: [item('0', clipped, 'pending', clipped)],
    },
    'text at the limit is kept': {
      todos: [{ content: 'y'.repeat(PLAN_TEXT_MAX_CHARS) }],
      expected: [item('0', 'y'.repeat(PLAN_TEXT_MAX_CHARS))],
    },
    'items past the cap are dropped': {
      todos: Array.from({ length: MAX_PLAN_ITEMS + 5 }, (hole, index) => ({
        content: `todo ${index}`,
      })),
      expected: Array.from({ length: MAX_PLAN_ITEMS }, (hole, index) =>
        item(String(index), `todo ${index}`),
      ),
    },
  };
  for (const [name, { todos, expected }] of Object.entries(cases)) {
    assert.deepEqual(planAfter([['TodoWrite', { todos }]]).items, expected, name);
  }
});

test('a new TodoWrite wins over the old list, and an empty or malformed one clears it', () => {
  const first = { todos: [{ content: 'Old one' }, { content: 'Old two' }] };
  const cases = {
    'another list': [{ todos: [{ content: 'New' }] }, [item('0', 'New')]],
    'an empty list': [{ todos: [] }, []],
    'no list': [{}, []],
    'a list that is not an array': [{ todos: 'nope' }, []],
  };
  for (const [name, [input, expected]] of Object.entries(cases)) {
    const items = planAfter([
      ['TodoWrite', first],
      ['TodoWrite', input],
    ]).items;
    assert.deepEqual(items, expected, name);
  }
});

test('finish answers with the items only when the plan changed', () => {
  const tracker = createPlanTracker();
  const todos = [{ content: 'One' }, { content: 'Two', status: 'completed' }];
  const answers = play(tracker, [
    ['TodoWrite', { todos }],
    ['TodoWrite', { todos }],
    ['TodoWrite', { todos: [{ content: 'One' }] }],
    ['TodoWrite', { todos: [] }],
    ['TodoWrite', { todos: [] }],
  ]);
  assert.deepEqual(answers, [
    [item('0', 'One'), item('1', 'Two', 'completed')],
    null,
    [item('0', 'One')],
    [],
    null,
  ]);
});

test('TaskCreate takes the id from the structured result, then from the text, then counts', () => {
  const cases = {
    'structured string id': [
      [['TaskCreate', { subject: 'A' }, { structured: { task: { id: 'abc' } } }]],
      ['abc'],
    ],
    'structured numeric id': [
      [['TaskCreate', { subject: 'A' }, { structured: { task: { id: 5 } } }]],
      ['5'],
    ],
    'the text when nothing is structured': [
      [['TaskCreate', { subject: 'A' }, created('Task #12 created successfully: A')]],
      ['12'],
    ],
    'structured wins over the text': [
      [
        [
          'TaskCreate',
          { subject: 'A' },
          { ...created('Task #12 created'), structured: { task: { id: '3' } } },
        ],
      ],
      ['3'],
    ],
    'a structured result without a task falls back to the text': [
      [
        [
          'TaskCreate',
          { subject: 'A' },
          { ...created('Task #9 created'), structured: { other: 1 } },
        ],
      ],
      ['9'],
    ],
    'nothing to read counts the creations': [
      [
        ['TaskCreate', { subject: 'A' }],
        ['TaskCreate', { subject: 'B' }, created('done')],
      ],
      ['1', '2'],
    ],
    'an id over 32 characters is cut': [
      [['TaskCreate', { subject: 'A' }, { structured: { task: { id: 'z'.repeat(40) } } }]],
      ['z'.repeat(32)],
    ],
    'text that does not start like a creation is no id': [
      [['TaskCreate', { subject: 'A' }, created('Created Task #4')]],
      ['1'],
    ],
  };
  for (const [name, [calls, ids]] of Object.entries(cases)) {
    const { source, items } = planAfter(/** @type {Call[]} */ (calls));
    assert.equal(source, 'task', name);
    assert.deepEqual(
      items.map((entry) => entry.id),
      ids,
      name,
    );
  }
});

test('TaskCreate stores the subject and the active form, pending', () => {
  const { items } = planAfter([
    [
      'TaskCreate',
      { subject: 'Design', activeForm: 'Designing', description: 'ignored' },
      created('Task #1 created'),
    ],
    ['TaskCreate', { subject: 'Build' }, created('Task #2 created')],
  ]);
  assert.deepEqual(items, [item('1', 'Design', 'pending', 'Designing'), item('2', 'Build')]);
});

test('TaskCreate ignores a blank subject and replaces a task that has the same id', () => {
  const cases = {
    'blank subject': [[['TaskCreate', { subject: '  ' }, created('Task #1 created')]], []],
    'no subject': [[['TaskCreate', {}, created('Task #1 created')]], []],
    'same id again moves to the end with the new subject': [
      [
        ['TaskCreate', { subject: 'A' }, created('Task #1 created')],
        ['TaskCreate', { subject: 'B' }, created('Task #2 created')],
        ['TaskCreate', { subject: 'A again' }, created('Task #1 created')],
      ],
      [item('2', 'B'), item('1', 'A again')],
    ],
  };
  for (const [name, [calls, expected]] of Object.entries(cases)) {
    assert.deepEqual(planAfter(/** @type {Call[]} */ (calls)).items, expected, name);
  }
});

test('TaskUpdate edits one task and leaves the others alone', () => {
  const setup = /** @type {Call[]} */ ([
    ['TaskCreate', { subject: 'Design', activeForm: 'Designing' }, created('Task #1 created')],
    ['TaskCreate', { subject: 'Build' }, created('Task #2 created')],
  ]);
  const cases = {
    status: [
      { taskId: '2', status: 'in_progress' },
      [item('1', 'Design', 'pending', 'Designing'), item('2', 'Build', 'in_progress')],
    ],
    'numeric task id': [
      { taskId: 2, status: 'completed' },
      [item('1', 'Design', 'pending', 'Designing'), item('2', 'Build', 'completed')],
    ],
    'subject and active form': [
      { taskId: '1', subject: 'Redesign', activeForm: 'Redesigning' },
      [item('1', 'Redesign', 'pending', 'Redesigning'), item('2', 'Build')],
    ],
    'blank subject and unknown status keep the old values': [
      { taskId: '1', subject: ' ', status: 'weird' },
      [item('1', 'Design', 'pending', 'Designing'), item('2', 'Build')],
    ],
    deleted: [{ taskId: '1', status: 'deleted' }, [item('2', 'Build')]],
  };
  for (const [name, [input, expected]] of Object.entries(cases)) {
    assert.deepEqual(planAfter([...setup, ['TaskUpdate', input]]).items, expected, name);
  }
});

test('TaskUpdate changes nothing for an unknown task, a missing id or a plan that is not made of tasks', () => {
  const tracker = createPlanTracker();
  const answers = play(tracker, [
    ['TaskUpdate', { taskId: '1', status: 'completed' }],
    ['TaskCreate', { subject: 'A' }, created('Task #1 created')],
    ['TaskUpdate', { taskId: '9', status: 'completed' }],
    ['TaskUpdate', { status: 'completed' }],
    ['TaskUpdate', { taskId: {}, status: 'completed' }],
    ['TaskUpdate', { taskId: '1', status: 'completed' }],
  ]);
  assert.deepEqual(
    answers.map((answer) => answer !== null),
    [false, true, false, false, false, true],
  );
  assert.deepEqual(tracker.state().items, [item('1', 'A', 'completed')]);

  const todos = createPlanTracker();
  play(todos, [
    ['TodoWrite', { todos: [{ content: 'One' }] }],
    ['TaskUpdate', { taskId: '0', status: 'completed' }],
  ]);
  assert.deepEqual(todos.state(), { source: 'todo', items: [item('0', 'One')] });
});

test('TaskList resyncs the plan from the tasks Claude Code reports', () => {
  const listed = {
    tasks: [
      { id: '1', subject: 'Design', status: 'completed' },
      { id: 2, subject: 'Build', status: 'in_progress' },
      { id: '3', subject: 'Ship', status: 'weird' },
      { id: '4', status: 'pending' },
      { subject: 'No id' },
      'text',
    ],
  };
  const { source, items } = planAfter([
    ['TaskCreate', { subject: 'Design', activeForm: 'Designing' }, created('Task #1 created')],
    ['TaskCreate', { subject: 'Stale' }, created('Task #7 created')],
    ['TaskList', {}, { structured: listed }],
  ]);
  assert.equal(source, 'task');
  assert.deepEqual(items, [
    item('1', 'Design', 'completed', 'Designing'),
    item('2', 'Build', 'in_progress'),
    item('3', 'Ship'),
  ]);
});

test('TaskList without a task array leaves the plan alone', () => {
  const cases = {
    'no structured result': undefined,
    'structured text': 'nothing',
    'no tasks field': { count: 0 },
    'tasks that is not an array': { tasks: 'none' },
  };
  for (const [name, structured] of Object.entries(cases)) {
    const tracker = createPlanTracker();
    const answers = play(tracker, [
      ['TaskCreate', { subject: 'A' }, created('Task #1 created')],
      ['TaskList', {}, { structured }],
    ]);
    assert.equal(answers[1], null, name);
    assert.deepEqual(tracker.state().items, [item('1', 'A')], name);
  }
});

test('a task list can empty the plan', () => {
  const tracker = createPlanTracker();
  const answers = play(tracker, [
    ['TaskCreate', { subject: 'A' }, created('Task #1 created')],
    ['TaskList', {}, { structured: { tasks: [] } }],
  ]);
  assert.deepEqual(answers[1], []);
  assert.equal(summarizePlan(tracker.state().items), null);
});

test('a failed, unmatched or untracked call leaves the plan alone', () => {
  const todos = { todos: [{ content: 'New' }] };
  const cases = {
    'error result': ['TodoWrite', todos, { isError: true }],
    'structured failure': ['TodoWrite', todos, { structured: { success: false } }],
    'structured success is fine for the rest': [
      'TodoWrite',
      { todos: [] },
      { structured: { success: true } },
    ],
    'task create that failed': [
      'TaskCreate',
      { subject: 'B' },
      { isError: true, text: 'Task #2 created' },
    ],
    'task update that failed': [
      'TaskUpdate',
      { taskId: '0', status: 'completed' },
      { structured: { success: false } },
    ],
  };
  for (const [name, call] of Object.entries(cases)) {
    const tracker = createPlanTracker({ source: 'todo', items: [item('0', 'Kept')] });
    const [answer] = play(tracker, [/** @type {Call} */ (call)]);
    const changed = name.startsWith('structured success');
    assert.equal(answer !== null, changed, name);
    assert.deepEqual(tracker.state().items, changed ? [] : [item('0', 'Kept')], name);
  }

  const tracker = createPlanTracker({ source: 'todo', items: [item('0', 'Kept')] });
  tracker.use({ toolUseId: 'bash', name: 'Bash', input: { command: 'ls' } });
  assert.equal(
    tracker.finish({ toolUseId: 'bash', isError: false, text: '', structured: undefined }),
    null,
  );
  assert.equal(
    tracker.finish({ toolUseId: 'unknown', isError: false, text: '', structured: undefined }),
    null,
  );
  assert.deepEqual(tracker.state().items, [item('0', 'Kept')]);
});

test('a result counts once, and a call whose result is an error is forgotten', () => {
  const tracker = createPlanTracker();
  tracker.use({ toolUseId: 'one', name: 'TodoWrite', input: { todos: [{ content: 'A' }] } });
  assert.equal(
    tracker.finish({ toolUseId: 'one', isError: true, text: '', structured: undefined }),
    null,
  );
  assert.equal(
    tracker.finish({ toolUseId: 'one', isError: false, text: '', structured: undefined }),
    null,
  );
  assert.deepEqual(tracker.state().items, []);
});

test('the two sources never mix: the last kind to write starts from its own list', () => {
  const todoThenTask = planAfter([
    ['TodoWrite', { todos: [{ content: 'Todo one' }, { content: 'Todo two' }] }],
    ['TaskCreate', { subject: 'Task one' }, created('Task #1 created')],
  ]);
  assert.deepEqual(todoThenTask, { source: 'task', items: [item('1', 'Task one')] });

  const taskThenTodo = planAfter([
    ['TaskCreate', { subject: 'Task one' }, created('Task #1 created')],
    ['TodoWrite', { todos: [{ content: 'Todo one' }] }],
  ]);
  assert.deepEqual(taskThenTodo, { source: 'todo', items: [item('0', 'Todo one')] });

  const todoThenList = planAfter([
    ['TodoWrite', { todos: [{ content: 'Todo one' }] }],
    [
      'TaskList',
      {},
      { structured: { tasks: [{ id: '5', subject: 'Listed', status: 'pending' }] } },
    ],
  ]);
  assert.deepEqual(todoThenList, { source: 'task', items: [item('5', 'Listed')] });
});

test('tasks past the cap are not added, and a task list is cut at the cap', () => {
  const tracker = createPlanTracker();
  const creates = Array.from(
    { length: MAX_PLAN_ITEMS + 1 },
    (hole, index) =>
      /** @type {Call} */ ([
        'TaskCreate',
        { subject: `task ${index}` },
        created(`Task #${index} created`),
      ]),
  );
  const answers = play(tracker, creates);
  assert.equal(tracker.state().items.length, MAX_PLAN_ITEMS);
  assert.equal(answers.at(-1), null);
  assert.equal(tracker.state().items.at(-1)?.id, String(MAX_PLAN_ITEMS - 1));

  const tasks = Array.from({ length: MAX_PLAN_ITEMS + 5 }, (hole, index) => ({
    id: String(index),
    subject: `task ${index}`,
  }));
  const listed = planAfter([['TaskList', {}, { structured: { tasks } }]]);
  assert.equal(listed.items.length, MAX_PLAN_ITEMS);
});

test('calls that never got a result are forgotten from the oldest on', () => {
  const tracker = createPlanTracker();
  for (let i = 0; i <= OPEN_CALL_LIMIT; i += 1) {
    tracker.use({
      toolUseId: `open-${i}`,
      name: 'TodoWrite',
      input: { todos: [{ content: `list ${i}` }] },
    });
  }
  const finish = (/** @type {string} */ toolUseId) =>
    tracker.finish({ toolUseId, isError: false, text: '', structured: undefined });
  assert.equal(finish('open-0'), null);
  assert.deepEqual(tracker.state().items, []);
  assert.deepEqual(finish('open-1'), [item('0', 'list 1')]);
  assert.deepEqual(finish(`open-${OPEN_CALL_LIMIT}`), [item('0', `list ${OPEN_CALL_LIMIT}`)]);
});

test('a resumed plan goes on from the seed', () => {
  const seed = {
    source: /** @type {const} */ ('task'),
    items: [item('1', 'Design'), item('2', 'Build')],
  };
  const tracker = createPlanTracker(seed);
  const answers = play(tracker, [
    ['TaskUpdate', { taskId: '2', status: 'in_progress', activeForm: 'Building' }],
    ['TaskCreate', { subject: 'Ship' }],
  ]);
  assert.deepEqual(answers[0], [
    item('1', 'Design'),
    item('2', 'Build', 'in_progress', 'Building'),
  ]);
  assert.deepEqual(
    tracker.state().items.map((entry) => entry.id),
    ['1', '2', '3'],
    'the count of created tasks starts from the seed',
  );

  const same = createPlanTracker({ source: 'todo', items: [item('0', 'One')] });
  assert.deepEqual(play(same, [['TodoWrite', { todos: [{ content: 'One' }] }]]), [null]);
});

test('the summary counts the done items and names the one in progress', () => {
  const cases = {
    empty: [[], null],
    'all pending': [[item('0', 'A'), item('1', 'B')], { done: 0, total: 2, current: null }],
    'active form is the headline': [
      [item('0', 'A', 'completed'), item('1', 'B', 'in_progress', 'Doing B'), item('2', 'C')],
      { done: 1, total: 3, current: 'Doing B' },
    ],
    'content when there is no active form': [
      [item('0', 'A', 'in_progress')],
      { done: 0, total: 1, current: 'A' },
    ],
    'the first one in progress': [
      [item('0', 'A', 'in_progress', 'Doing A'), item('1', 'B', 'in_progress', 'Doing B')],
      { done: 0, total: 2, current: 'Doing A' },
    ],
    'everything done': [
      [item('0', 'A', 'completed'), item('1', 'B', 'completed')],
      { done: 2, total: 2, current: null },
    ],
  };
  for (const [name, [items, expected]] of Object.entries(cases)) {
    assert.deepEqual(summarizePlan(/** @type {PlanItem[]} */ (items)), expected, name);
  }
});

/**
 * @param {'live' | 'history'} mode
 * @param {any[]} messages
 * @param {import('../../src/server/plan.js').PlanState} [plan]
 */
const runWith = (mode, messages, plan) => {
  const normalizer = createNormalizer({ mode, plan });
  const outputs = messages.flatMap((message) => normalizer.push(message));
  return { normalizer, outputs };
};

/** @param {{kind: string, event?: {type: string}}[]} outputs */
const shapeOf = (outputs) =>
  outputs.map((out) => (out.kind === 'event' ? out.event?.type : out.kind));

/**
 * @param {string} toolUseId
 * @param {string} name
 * @param {object} input
 * @param {{text?: string, isError?: boolean, structured?: unknown}} [outcome]
 */
const exchange = (toolUseId, name, input, outcome = {}) => [
  assistantToolUse({ messageId: `m-${toolUseId}`, toolUseId, name, input }),
  toolResult({ toolUseId, ...outcome }),
];

for (const mode of /** @type {const} */ (['live', 'history'])) {
  test(`the ${mode} normalizer emits a plan after the tool result, and only when it changed`, () => {
    const todos = { todos: [{ content: 'One', status: 'in_progress', activeForm: 'Doing one' }] };
    const { normalizer, outputs } = runWith(mode, [
      ...exchange('t1', 'TodoWrite', todos),
      ...exchange('t2', 'TodoWrite', todos),
      ...exchange('t3', 'TodoWrite', { todos: [{ content: 'One', status: 'completed' }] }),
    ]);
    assert.deepEqual(shapeOf(outputs), [
      'tool_use',
      'tool_result',
      'plan',
      'tool_use',
      'tool_result',
      'tool_use',
      'tool_result',
      'plan',
    ]);
    const plans = outputs.flatMap((out) => (out.kind === 'plan' ? [out.items] : []));
    assert.deepEqual(plans, [
      [item('0', 'One', 'in_progress', 'Doing one')],
      [item('0', 'One', 'completed')],
    ]);
    assert.deepEqual(normalizer.plan(), { source: 'todo', items: plans[1] });
  });

  test(`the ${mode} normalizer ignores plan calls of subagents and failed calls`, () => {
    const todos = { todos: [{ content: 'Theirs' }] };
    const subagent = assistantToolUse({
      messageId: 'sub',
      toolUseId: 'sub-1',
      name: 'TodoWrite',
      input: todos,
      parent: 'agent-1',
    });
    const { normalizer, outputs } = runWith(mode, [
      subagent,
      toolResult({ toolUseId: 'sub-1' }),
      ...exchange('t2', 'TodoWrite', todos, { isError: true }),
      ...exchange('t3', 'Bash', { command: 'ls' }),
    ]);
    assert.equal(
      outputs.some((out) => out.kind === 'plan'),
      false,
    );
    assert.deepEqual(normalizer.plan(), { source: null, items: [] });
  });

  test(`the ${mode} normalizer reads a created task id from the result text`, () => {
    const { normalizer } = runWith(mode, [
      ...exchange(
        't1',
        'TaskCreate',
        { subject: 'Design' },
        { text: 'Task #4 created successfully: Design' },
      ),
      ...exchange('t2', 'TaskUpdate', { taskId: '4', status: 'completed' }),
    ]);
    assert.deepEqual(normalizer.plan(), {
      source: 'task',
      items: [item('4', 'Design', 'completed')],
    });
  });
}

test('the structured result is trusted only when the user message holds a single tool result', () => {
  const calls = assistantToolUse({
    messageId: 'm',
    toolUseId: 't1',
    name: 'TaskCreate',
    input: { subject: 'One' },
  });
  const second = assistantToolUse({
    messageId: 'm2',
    toolUseId: 't2',
    name: 'TaskCreate',
    input: { subject: 'Two' },
  });
  const block = (/** @type {string} */ toolUseId, /** @type {string} */ text) => ({
    type: 'tool_result',
    tool_use_id: toolUseId,
    content: text,
  });
  const cases = {
    'one result': {
      content: [block('t1', 'created')],
      expected: ['77'],
    },
    'two results share nothing structured': {
      content: [block('t1', 'Task #1 created'), block('t2', 'Task #2 created')],
      expected: ['1', '2'],
    },
  };
  for (const [name, { content, expected }] of Object.entries(cases)) {
    const { normalizer } = runWith('live', [
      calls,
      second,
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content },
        parent_tool_use_id: null,
        tool_use_result: { task: { id: '77' } },
      },
    ]);
    assert.deepEqual(
      normalizer.plan().items.map((entry) => entry.id),
      expected,
      name,
    );
  }
});

test('a normalizer built from a seed goes on with the plan', () => {
  const seed = {
    source: /** @type {const} */ ('task'),
    items: [item('1', 'Design'), item('2', 'Build')],
  };
  const { outputs, normalizer } = runWith(
    'live',
    exchange('t1', 'TaskUpdate', { taskId: '1', status: 'completed' }),
    seed,
  );
  assert.deepEqual(shapeOf(outputs), ['tool_use', 'tool_result', 'plan']);
  assert.deepEqual(normalizer.plan().items, [item('1', 'Design', 'completed'), item('2', 'Build')]);
});

test('the history loader returns the plan its transcript ended with', async () => {
  const fake = createFakeAgent({
    messages: {
      todo: [
        ...exchange('t1', 'TodoWrite', { todos: [{ content: 'Old' }] }),
        ...exchange('t2', 'TodoWrite', {
          todos: [
            { content: 'A', status: 'completed' },
            { content: 'B', status: 'in_progress', activeForm: 'Doing B' },
          ],
        }),
      ],
      task: [
        ...exchange(
          't1',
          'TaskCreate',
          { subject: 'A' },
          { text: 'Task #1 created successfully: A' },
        ),
        ...exchange(
          't2',
          'TaskCreate',
          { subject: 'B' },
          { text: 'Task #2 created successfully: B' },
        ),
        ...exchange('t3', 'TaskUpdate', { taskId: '1', status: 'completed' }),
      ],
      none: exchange('t1', 'Bash', { command: 'ls' }),
    },
  });
  const history = createHistory({ agent: fake.agent, root: createProjectRoot(ROOT), now: () => 0 });
  const cases = {
    todo: {
      source: 'todo',
      items: [item('0', 'A', 'completed'), item('1', 'B', 'in_progress', 'Doing B')],
    },
    task: { source: 'task', items: [item('1', 'A', 'completed'), item('2', 'B')] },
    none: { source: null, items: [] },
  };
  for (const [sessionId, expected] of Object.entries(cases)) {
    const { plan } = await history.loadHistoryEvents(sessionId, PROJECT);
    assert.deepEqual(plan, expected, sessionId);
  }
});
