import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDomainError } from '../helpers/errors.js';
import { WORK_DIR, setupManager } from '../helpers/manager.js';
import { eventsOf } from '../helpers/session-events.js';
import { settle, waitFor } from '../helpers/wait.js';

/** @typedef {import('../helpers/fake-pi.js').FakePiProcess} FakePiProcess */

const PNG = 'iVBORw0KGgo=';

/**
 * @param {Parameters<ReturnType<typeof setupManager>['manager']['create']>[0]} [request]
 * @param {FakePiProcess['answers']} [answers] what pi answers instead of the defaults
 */
async function startPi(request = {}, answers = {}) {
  const ctx = setupManager();
  Object.assign(ctx.fakePi.answers, answers);
  const session = await ctx.manager.create({ harness: 'pi', ...request });
  const proc = ctx.fakePi.processes[0];
  await waitFor(() => session.summary().model !== null, 'the start model');
  await settle();
  return { ...ctx, session, proc };
}

/** @param {FakePiProcess} proc */
const commandTypes = (proc) =>
  proc.commands.map((command) => command.type).filter((type) => !type.startsWith('get_'));

/**
 * @param {string} text
 * @param {Record<string, unknown>} [fields]
 */
const assistant = (text, fields = {}) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  stopReason: 'stop',
  usage: { cost: { total: 0.5 } },
  ...fields,
});

/** @param {FakePiProcess} proc */
function runTurn(proc, text = 'Done') {
  proc.emit(
    { type: 'agent_start' },
    { type: 'message_start', message: assistant('') },
    { type: 'message_end', message: assistant(text) },
    { type: 'turn_end' },
    { type: 'agent_end', willRetry: false },
    { type: 'agent_settled', aborted: false },
  );
}

test('a pi session runs pi in RPC mode in its directory, under its own id', async () => {
  const { session, proc, manager } = await startPi();
  assert.deepEqual(
    [proc.command, proc.args, proc.options.cwd],
    ['/opt/pi/bin/pi', ['--mode', 'rpc', '--session-id', session.id], WORK_DIR],
  );
  const summary = session.summary();
  assert.deepEqual(
    [summary.harness, summary.model, summary.effort, summary.status, summary.permissionMode],
    ['pi', 'anthropic/claude-sonnet-4', 'medium', 'idle', 'default'],
  );
  await waitFor(() => session.models.length > 0, 'the models');
  assert.deepEqual(session.models, [
    {
      value: 'anthropic/claude-sonnet-4',
      resolved: null,
      name: 'Claude Sonnet 4',
      description: 'anthropic',
      efforts: ['off', 'minimal', 'low', 'medium', 'high'],
    },
    {
      value: 'openai/gpt-5',
      resolved: null,
      name: 'GPT-5',
      description: 'openai',
      efforts: ['off', 'low', 'medium', 'high', 'xhigh'],
    },
    { value: 'ollama/llama3', resolved: null, name: 'Llama 3', description: 'ollama', efforts: [] },
  ]);
  await waitFor(() => session.summary().context !== null, 'the context');
  assert.deepEqual(session.summary().context, {
    percentage: 12,
    totalTokens: 24_800,
    maxTokens: 200_000,
    autoCompact: true,
  });
  assert.deepEqual(await session.skills(), [
    { name: 'fix-tests', description: 'Fix failing tests', argumentHint: '' },
  ]);
  assert.equal(session.mcp.servers().length, 0);

  manager.close(session.id);
  await waitFor(() => proc.child.stdin.writableEnded, 'stdin closed');
  assert.deepEqual(proc.kills, []);
});

test('a model pi cannot use yet leaves the start model to the default', async () => {
  const { session } = await startPi(
    {},
    {
      get_state: {
        model: { provider: 'unknown', id: 'unknown', reasoning: false },
        thinkingLevel: 'off',
      },
    },
  );
  assert.deepEqual([session.summary().model, session.summary().effort], ['default', 'off']);
});

test('messages go to pi as prompts that queue behind its run, and a run is a turn', async () => {
  const { session, proc } = await startPi();
  session.send('hi');
  session.send('look', [
    { mediaType: 'image/png', data: PNG },
    { name: 'notes.md', text: '# notes' },
  ]);
  await waitFor(() => proc.sent('prompt').length === 2, 'the prompts');
  const [first, second] = proc.sent('prompt');
  assert.deepEqual(
    { ...first, id: undefined },
    { type: 'prompt', message: 'hi', streamingBehavior: 'followUp', id: undefined },
  );
  assert.deepEqual(second.images, [{ type: 'image', data: PNG, mimeType: 'image/png' }]);
  assert.match(
    second.message,
    /^look\n\n<attached-file name="notes.md">\n# notes\n<\/attached-file>$/,
  );
  assert.equal(session.summary().status, 'running');

  runTurn(proc);
  await waitFor(() => session.summary().status === 'idle', 'idle');
  const events = eventsOf(session);
  assert.deepEqual(
    events.map((event) => event.type),
    ['user', 'user', 'text', 'turn_end'],
  );
  assert.deepEqual(
    [
      events[2].text,
      events[3].ok,
      events[3].costUsd,
      session.summary().turns,
      session.summary().costUsd,
    ],
    ['Done', true, 0.5, 1, 0.5],
  );
});

test('a prompt pi refuses is a notice and leaves the session idle', async () => {
  const { session, proc } = await startPi({}, { prompt: new Error('No model selected') });
  session.send('hi');
  await waitFor(() => session.summary().status === 'idle', 'idle');
  assert.ok(
    eventsOf(session).some(
      (event) =>
        event.type === 'notice' && event.text === 'pi refused the message: No model selected',
    ),
  );
  assert.equal(proc.sent('prompt').length, 1);
});

test('a prompt an extension command handles starts no run', async () => {
  const { session } = await startPi({}, { prompt: { disposition: 'handled' } });
  session.send('/todo');
  await waitFor(() => session.summary().status === 'idle', 'idle');
});

test('an interrupt clears the queue of pi, then aborts, and drops the sends it held', async () => {
  let prompts = 0;
  const { session, proc } = await startPi(
    {},
    {
      prompt: () => {
        prompts += 1;
        return { disposition: prompts === 1 ? 'started' : 'queued' };
      },
      clear_queue: { steering: [], followUp: ['second'] },
    },
  );
  session.send('first');
  proc.emit({ type: 'agent_start' });
  session.send('second');
  await waitFor(() => proc.sent('prompt').length === 2, 'the prompts');
  await settle();
  await session.interrupt();
  assert.deepEqual(commandTypes(proc), ['prompt', 'prompt', 'clear_queue', 'abort']);
  assert.ok(
    eventsOf(session).some(
      (event) => event.type === 'notice' && event.text === 'Interrupted, 1 queued message dropped',
    ),
  );
  proc.emit(
    { type: 'message_start', message: assistant('') },
    { type: 'message_end', message: assistant('part', { stopReason: 'aborted' }) },
    { type: 'agent_end', willRetry: false },
    { type: 'agent_settled', aborted: true },
  );
  await waitFor(() => session.summary().status === 'idle', 'idle');
  const end = eventsOf(session).find((event) => event.type === 'turn_end');
  assert.deepEqual([end?.ok, end?.subtype], [false, 'interrupted']);
});

test('an interrupt still aborts the run when pi refuses to clear its queue', async () => {
  const { session, proc } = await startPi({}, { clear_queue: new Error('busy') });
  session.send('first');
  proc.emit({ type: 'agent_start' });
  await waitFor(() => proc.sent('prompt').length === 1, 'the prompt');
  await settle();
  await session.interrupt();
  assert.deepEqual(commandTypes(proc), ['prompt', 'clear_queue', 'abort']);
});

test('model, effort and title changes are pi commands; modes and tasks are refused', async () => {
  const { session, proc } = await startPi();
  await waitFor(() => session.models.length > 0, 'the models');
  assert.equal(await session.setModel('openai/gpt-5'), 'openai/gpt-5');
  assert.equal(await session.setEffort('xhigh'), 'xhigh');
  await session.rename('Fix the tests');
  assert.deepEqual(
    proc.commands
      .filter((command) => !command.type.startsWith('get_'))
      .map(({ id: _id, ...command }) => command),
    [
      { type: 'set_model', provider: 'openai', modelId: 'gpt-5' },
      { type: 'set_thinking_level', level: 'xhigh' },
      { type: 'set_session_name', name: 'Fix the tests' },
    ],
  );
  assert.equal(session.summary().title, 'Fix the tests');
  await assert.rejects(session.setEffort('max'), isDomainError('bad_request'));
  await assert.rejects(session.setMode('plan'), isDomainError('mode_rejected'));
  await assert.rejects(session.stopTask('task-1'), isDomainError('not_found'));

  proc.answers.set_model = new Error('Model not found');
  await assert.rejects(session.setModel('ollama/llama3'), isDomainError('model_rejected'));
});

test('a dialog of a pi extension is cancelled with a notice, a notification is a notice', async () => {
  const { session, proc } = await startPi();
  proc.emit(
    {
      type: 'extension_ui_request',
      id: 'ui-1',
      method: 'confirm',
      title: 'Run rm?',
      message: 'sure',
    },
    {
      type: 'extension_ui_request',
      id: 'ui-2',
      method: 'notify',
      message: 'Saved',
      notifyType: 'warning',
    },
    {
      type: 'extension_ui_request',
      id: 'ui-3',
      method: 'setStatus',
      statusKey: 'k',
      statusText: 'x',
    },
  );
  await waitFor(() => proc.sent('extension_ui_response').length === 1, 'the answer');
  assert.deepEqual(proc.sent('extension_ui_response'), [
    { type: 'extension_ui_response', id: 'ui-1', cancelled: true },
  ]);
  await waitFor(() => eventsOf(session).length === 2, 'the notices');
  assert.deepEqual(
    eventsOf(session).map((event) => [event.level, event.text]),
    [
      ['warn', 'A pi extension asked "Run rm?", which pitwall cannot answer: cancelled'],
      ['warn', 'Saved'],
    ],
  );
});

test('a pi session restored after a restart opens its session file again and shows its transcript', async () => {
  const sessionId = '51000000-0000-4000-8000-000000000000';
  const ctx = setupManager();
  Object.assign(ctx.fakePi.answers, {
    get_session_stats: { cost: 0.5 },
    get_messages: {
      messages: [{ role: 'user', content: 'fix the tests' }, assistant('Fixed')],
    },
  });
  const restored = ctx.manager.restore(
    [
      {
        id: sessionId,
        harness: 'pi',
        cwd: WORK_DIR,
        title: 'Fix the tests',
        permissionMode: 'default',
        model: 'openai/gpt-5',
        effort: null,
        costUsd: 0.5,
      },
    ],
    ['default'],
  );
  assert.equal(await restored, true);
  const proc = ctx.fakePi.processes[0];
  const session = /** @type {NonNullable<ReturnType<typeof ctx.manager.get>>} */ (
    ctx.manager.get(sessionId)
  );
  assert.deepEqual(proc.args, ['--mode', 'rpc', '--session-id', sessionId]);
  await waitFor(() => eventsOf(session).length === 3, 'the transcript');
  assert.deepEqual(
    eventsOf(session).map((event) => event.text),
    ['fix the tests', 'Fixed', 'Resumed session'],
  );
  await waitFor(() => session.summary().model === 'openai/gpt-5', 'the restored model');
  assert.equal(proc.sent('set_model').length, 1);
  const summary = session.summary();
  assert.deepEqual(
    [summary.title, summary.started, summary.costUsd, summary.cwd],
    ['Fix the tests', true, 0.5, WORK_DIR],
  );
  assert.deepEqual(session.liveEntry(), {
    id: sessionId,
    harness: 'pi',
    cwd: WORK_DIR,
    title: 'Fix the tests',
    permissionMode: 'default',
    model: 'openai/gpt-5',
    effort: 'medium',
    costUsd: 0.5,
  });

  proc.emit({ type: 'agent_start' }, { type: 'message_end', message: assistant('More') });
  proc.emit({ type: 'agent_end', willRetry: false }, { type: 'agent_settled', aborted: false });
  await waitFor(() => session.summary().turns === 1, 'the turn');
  assert.equal(session.summary().costUsd, 1);
});

test('a resumed pi session reads its cost and transcript before its first prompt', async () => {
  const ctx = setupManager();
  await ctx.manager.create({
    harness: 'pi',
    resume: '52000000-0000-4000-8000-000000000000',
    cwd: WORK_DIR,
    prompt: 'go on',
  });
  const proc = ctx.fakePi.processes[0];
  await waitFor(() => proc.sent('prompt').length === 1, 'the prompt');
  assert.deepEqual(
    proc.commands.slice(0, 3).map((command) => command.type),
    ['get_state', 'get_session_stats', 'get_messages'],
  );
});

test('pi exiting fails the session, and a failed pi session cannot be renamed', async () => {
  const { session, proc } = await startPi();
  proc.exit(1, null);
  await waitFor(() => session.failed, 'the failure');
  assert.equal(session.summary().error, 'pi exited with code 1');
  await assert.rejects(session.rename('later'), isDomainError('not_live'));
});

test('a pi that cannot start fails the session with the spawn error', async () => {
  const { session, proc } = await startPi();
  proc.child.emit('error', new Error('spawn /opt/pi/bin/pi ENOENT'));
  await waitFor(() => session.failed, 'the failure');
  assert.equal(session.summary().error, 'spawn /opt/pi/bin/pi ENOENT');
});

test('an unknown harness is a bad request', async () => {
  const { manager, fakePi } = setupManager();
  await assert.rejects(manager.create({ harness: 'codex' }), isDomainError('bad_request'));
  assert.equal(fakePi.processes.length, 0);
});

test('stderr of pi goes to the trace, and records to the trace by type', async () => {
  const { session, proc } = await startPi();
  proc.writeStderr('Warning: No models available');
  proc.emit({ type: 'queue_update', steering: [], followUp: [] });
  await waitFor(
    () => session.trace.all().some((entry) => entry.title === 'queue_update'),
    'the trace',
  );
  assert.ok(
    session.trace
      .all()
      .some((entry) => entry.kind === 'stderr' && entry.detail === 'Warning: No models available'),
  );
});
