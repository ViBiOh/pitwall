import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDomainError } from '../helpers/errors.js';
import { PI_MODELS, piSessionsDir, writePiSession } from '../helpers/fake-pi.js';
import { ROOT_DIR, WORK_DIR, setupManager } from '../helpers/manager.js';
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
    { name: 'llama', description: 'Manage llama.cpp models', argumentHint: '' },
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

test('/compact is the compact command of pi, and messages sent meanwhile wait for it', async () => {
  const { session, proc } = await startPi({}, { compact: 'hold' });
  session.send('/compact  keep the test names ');
  const command = await proc.nextCommand('compact');
  assert.deepEqual(
    { ...command, id: undefined },
    { type: 'compact', customInstructions: 'keep the test names', id: undefined },
  );
  session.send('next');
  proc.emit({ type: 'compaction_start', reason: 'manual' });
  await waitFor(
    () => eventsOf(session).some((event) => event.text === 'Compacting the conversation'),
    'the start notice',
  );
  assert.deepEqual([proc.sent('prompt').length, session.summary().status], [0, 'running']);

  proc.emit(
    { type: 'compaction_end', reason: 'manual', aborted: false },
    { id: command.id, type: 'response', command: 'compact', success: true, data: {} },
  );
  await waitFor(() => proc.sent('prompt').length === 1, 'the held prompt');
  assert.equal(proc.sent('prompt')[0].message, 'next');
  runTurn(proc);
  await waitFor(() => session.summary().status === 'idle', 'idle');
  assert.ok(eventsOf(session).some((event) => event.text === 'Conversation compacted'));
});

test('a compaction alone ends idle, and pi failing it is its own notice', async () => {
  const { session, proc } = await startPi({}, { compact: new Error('Nothing to compact') });
  session.send('/compact');
  await waitFor(() => proc.sent('compact').length === 1, 'the compact command');
  proc.emit({ type: 'compaction_end', reason: 'manual', errorMessage: 'Nothing to compact' });
  await waitFor(() => session.summary().status === 'idle', 'idle');
  assert.deepEqual(
    eventsOf(session)
      .filter((event) => event.type === 'notice')
      .map((event) => event.text),
    ['Compaction failed: Nothing to compact'],
  );
  assert.deepEqual(
    { ...proc.sent('compact')[0], id: undefined },
    { type: 'compact', id: undefined },
  );
});

test('/compact during a run is refused instead of aborting the run', async () => {
  const { session, proc } = await startPi();
  session.send('work');
  await waitFor(() => proc.sent('prompt').length === 1, 'the prompt');
  proc.emit({ type: 'agent_start' });
  await settle();
  session.send('/compact');
  await waitFor(
    () =>
      eventsOf(session).some(
        (event) =>
          event.text === 'pi compacts only between runs: send /compact again once this run ends',
      ),
    'the refusal',
  );
  assert.equal(proc.sent('compact').length, 0);
  runTurn(proc);
  await waitFor(() => session.summary().status === 'idle', 'idle');
});

test('an interrupt during a compaction aborts it and drops the messages held for it', async () => {
  const { session, proc } = await startPi({}, { compact: 'hold' });
  session.send('/compact');
  const command = await proc.nextCommand('compact');
  session.send('held');
  await session.interrupt();
  assert.equal(proc.sent('abort').length, 1);
  proc.emit(
    { type: 'compaction_end', reason: 'manual', aborted: true },
    { id: command.id, type: 'response', command: 'compact', success: false, error: 'aborted' },
  );
  await waitFor(() => session.summary().status === 'idle', 'idle');
  assert.equal(proc.sent('prompt').length, 0);
});

test('the context offers to compact when pi does not compact on its own', async () => {
  const { session } = await startPi(
    {},
    { get_state: { model: PI_MODELS[0], thinkingLevel: 'medium', autoCompactionEnabled: false } },
  );
  await waitFor(() => session.summary().context !== null, 'the context');
  assert.equal(session.summary().context?.autoCompact, false);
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

/**
 * @param {ReturnType<typeof eventsOf>} events
 * @returns {Record<string, any>[]}
 */
const requestsOf = (events) => events.filter((event) => event.type === 'permission_request');

test('a dialog of a pi extension is a question card, and its answer goes back to pi', async () => {
  const { session, proc } = await startPi();
  proc.emit(
    {
      type: 'extension_ui_request',
      id: 'ui-1',
      method: 'select',
      title: 'Pick',
      options: ['a', 'b'],
    },
    {
      type: 'extension_ui_request',
      id: 'ui-2',
      method: 'confirm',
      title: 'Run rm?',
      message: 'sure',
    },
    { type: 'extension_ui_request', id: 'ui-3', method: 'input', title: 'Name', placeholder: 'x' },
    { type: 'extension_ui_request', id: 'ui-4', method: 'editor', title: 'Edit', prefill: 'body' },
  );
  await waitFor(() => requestsOf(eventsOf(session)).length === 4, 'the cards');
  const [select, confirm, input, editor] = requestsOf(eventsOf(session));
  assert.deepEqual(
    [select.kind, select.title, select.input.questions],
    [
      'question',
      'A pi extension has a question',
      [{ question: 'Pick', options: [{ label: 'a' }, { label: 'b' }], freeText: false }],
    ],
  );
  assert.deepEqual(confirm.input.questions[0].detail, 'sure');
  assert.deepEqual(input.input.questions[0], { question: 'Name', options: [], placeholder: 'x' });
  assert.deepEqual(editor.input.questions[0], {
    question: 'Edit',
    options: [],
    multiline: true,
    prefill: 'body',
  });
  assert.deepEqual([session.summary().status, session.summary().attention], ['awaiting', 'Pick']);

  const allow = /** @type {const} */ ({ decision: 'allow', scope: 'once' });
  session.broker.decide(select.requestId, { ...allow, answers: { Pick: 'b' } });
  session.broker.decide(confirm.requestId, { ...allow, answers: { 'Run rm?': 'Yes' } });
  session.broker.decide(input.requestId, { decision: 'deny', scope: 'once' });
  session.broker.decide(editor.requestId, { ...allow, answers: { Edit: 'new body' } });
  await waitFor(() => proc.sent('extension_ui_response').length === 4, 'the answers');
  assert.deepEqual(
    proc.sent('extension_ui_response').map(({ type: _type, ...answer }) => answer),
    [
      { id: 'ui-1', value: 'b' },
      { id: 'ui-2', confirmed: true },
      { id: 'ui-3', cancelled: true },
      { id: 'ui-4', value: 'new body' },
    ],
  );
});

test('a dialog pi stops waiting for, or one an interrupt ends, is taken away', async () => {
  const { session, proc } = await startPi();
  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-1',
    method: 'confirm',
    title: 'Quick?',
    // A fraction, which AbortSignal.timeout refuses
    timeout: 20.5,
  });
  await waitFor(() => proc.sent('extension_ui_response').length === 1, 'the timeout');
  assert.deepEqual(proc.sent('extension_ui_response')[0], {
    type: 'extension_ui_response',
    id: 'ui-1',
    cancelled: true,
  });
  assert.equal(session.broker.pendingCount(), 0);

  proc.emit({ type: 'agent_start' });
  proc.emit({ type: 'extension_ui_request', id: 'ui-2', method: 'input', title: 'Name' });
  await waitFor(() => session.broker.pendingCount() === 1, 'the card');
  await session.interrupt();
  await waitFor(() => proc.sent('extension_ui_response').length === 2, 'the cancel');
  assert.deepEqual(proc.sent('extension_ui_response')[1].cancelled, true);
});

test('a dialog the page cannot show is cancelled with a notice, a notification is a notice', async () => {
  const { session, proc } = await startPi();
  proc.emit(
    { type: 'extension_ui_request', id: 'ui-1', method: 'select', title: 'Empty', options: [] },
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
      ['warn', 'A pi extension asked "Empty", which pitwall cannot show: cancelled'],
      ['warn', 'Saved'],
    ],
  );
});

test('the MCP panel of a pi session runs pi’s /mcp outside the transcript, and signs in', async () => {
  const authUrl =
    'https://auth.example/authorize?state=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A4567%2Fcallback';
  const redirect = 'http://127.0.0.1:4567/callback?code=secret&state=abc';
  /** @param {string} message */
  const notify = (message) => ({
    type: 'extension_ui_request',
    id: `n-${message.length}`,
    method: 'notify',
    message,
    notifyType: 'info',
  });
  /** @type {FakePiProcess | null} */
  let current = null;
  /** @type {Record<string, Record<string, unknown>[]>} */
  const shows = {
    '/mcp': [
      notify(
        'datadog: connected, 45 tools (codemode)\nslack: needs sign-in, run /mcp login slack (direct)',
      ),
    ],
    '/mcp reconnect datadog': [
      notify('Reconnected to MCP server "datadog" (connected, 45 tools).'),
    ],
    '/mcp login slack': [
      notify(`Sign in to MCP server "slack" in your browser:\n${authUrl}`),
      {
        type: 'extension_ui_request',
        id: 'd1',
        method: 'input',
        title: 'Waiting for sign-in to "slack".',
      },
    ],
  };
  const { session, proc } = await startPi(
    {},
    {
      get_commands: {
        commands: [{ name: 'mcp', sourceInfo: { source: 'builtin', path: 'builtin:mcp' } }],
      },
      prompt: (command) => {
        current?.emit(...shows[command.message]);
        return command.message === '/mcp login slack' ? 'hold' : { disposition: 'handled' };
      },
    },
  );
  current = proc;
  const traced = session.trace.all().length;

  assert.deepEqual(await session.mcp.refresh(), [
    { name: 'datadog', status: 'connected', toolCount: 45 },
    { name: 'slack', status: 'needs-auth', toolCount: 0, signIn: 'browser' },
  ]);
  await session.mcp.reconnect('datadog');
  await assert.rejects(session.mcp.setEnabled('datadog', false), isDomainError('bad_request'));

  const started = await session.mcp.startAuth('slack');
  assert.deepEqual([started.status, 'authUrl' in started && started.authUrl], ['pending', authUrl]);
  const finished = session.mcp.completeAuth('slack', redirect);
  assert.deepEqual(await proc.nextCommand('extension_ui_response'), {
    type: 'extension_ui_response',
    id: 'd1',
    value: redirect,
  });
  const login = proc.sent('prompt').find((command) => command.message === '/mcp login slack');
  proc.emit(notify('Signed in to MCP server "slack" (12 tools).'), {
    id: login?.id,
    type: 'response',
    command: 'prompt',
    success: true,
    data: { disposition: 'handled' },
  });
  await finished;

  assert.deepEqual(eventsOf(session), []);
  assert.equal(session.broker.pendingCount(), 0);
  assert.equal(session.trace.all().length, traced);
  assert.equal(session.summary().status, 'idle');
});

/**
 * @param {string} sessionId
 * @param {{name?: string}} [options]
 */
const writeTranscript = (sessionId, { name } = {}) =>
  writePiSession(piSessionsDir(ROOT_DIR), {
    id: sessionId,
    cwd: WORK_DIR,
    entries: [
      { message: { role: 'user', content: 'fix the tests' } },
      { message: assistant('Fixed') },
      ...(name ? [{ type: 'session_info', name }] : []),
    ],
  });

/** @param {string} sessionId */
const liveEntry = (sessionId) => ({
  id: sessionId,
  harness: 'pi',
  cwd: WORK_DIR,
  title: 'Fix the tests',
  permissionMode: /** @type {const} */ ('default'),
  model: 'openai/gpt-5',
  effort: null,
  costUsd: 0.5,
});

test('a pi session restored after a restart opens its session file again and shows its transcript', async () => {
  const sessionId = '51000000-0000-4000-8000-000000000000';
  await writeTranscript(sessionId, { name: 'Fix the tests' });
  const ctx = setupManager();
  Object.assign(ctx.fakePi.answers, { get_session_stats: { cost: 0.5 } });
  assert.equal(await ctx.manager.restore([liveEntry(sessionId)], ['default']), true);
  const proc = ctx.fakePi.processes[0];
  const session = /** @type {NonNullable<ReturnType<typeof ctx.manager.get>>} */ (
    ctx.manager.get(sessionId)
  );
  assert.deepEqual(proc.args, ['--mode', 'rpc', '--session-id', sessionId]);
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
  assert.deepEqual(session.liveEntry(), { ...liveEntry(sessionId), effort: 'medium' });

  proc.emit({ type: 'agent_start' }, { type: 'message_end', message: assistant('More') });
  proc.emit({ type: 'agent_end', willRetry: false }, { type: 'agent_settled', aborted: false });
  await waitFor(() => session.summary().turns === 1, 'the turn');
  assert.equal(session.summary().costUsd, 1);
});

test('a restored pi session that pi never answered starts again under its id', async () => {
  const sessionId = '53000000-0000-4000-8000-000000000000';
  const ctx = setupManager();
  assert.equal(await ctx.manager.restore([liveEntry(sessionId)], ['default']), true);
  const session = /** @type {NonNullable<ReturnType<typeof ctx.manager.get>>} */ (
    ctx.manager.get(sessionId)
  );
  assert.deepEqual(ctx.fakePi.processes[0].args, ['--mode', 'rpc', '--session-id', sessionId]);
  assert.deepEqual(
    [session.summary().title, session.summary().cwd, eventsOf(session).map((event) => event.text)],
    ['Fix the tests', WORK_DIR, ['Resumed session']],
  );
});

test('a resumed pi session shows the transcript of its file and reads its cost before its first prompt', async () => {
  const sessionId = '52000000-0000-4000-8000-000000000000';
  await writeTranscript(sessionId);
  const ctx = setupManager();
  const session = await ctx.manager.create({ resume: sessionId, prompt: 'go on' });
  const proc = ctx.fakePi.processes[0];
  await waitFor(() => proc.sent('prompt').length === 1, 'the prompt');
  assert.deepEqual(
    proc.commands.slice(0, 2).map((command) => command.type),
    ['get_state', 'get_session_stats'],
  );
  assert.deepEqual(
    [session.summary().harness, session.summary().title, session.summary().cwd],
    ['pi', 'fix the tests', WORK_DIR],
  );
  assert.deepEqual(
    eventsOf(session)
      .slice(0, 3)
      .map((event) => event.text),
    ['fix the tests', 'Fixed', 'Resumed session'],
  );
});

test('a failed pi session is renamed by a pi started for that one command', async () => {
  const { session, proc, fakePi } = await startPi();
  const path = await writeTranscript(session.id);
  proc.exit(1, null);
  await waitFor(() => session.failed, 'the failure');
  assert.equal(session.summary().error, 'pi exited with code 1');

  await session.rename('later');
  const renamer = fakePi.processes[1];
  assert.deepEqual(renamer.args, [
    '--mode',
    'rpc',
    '--offline',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--session',
    path,
  ]);
  assert.equal(renamer.options.cwd, WORK_DIR);
  assert.deepEqual(
    renamer.commands.map(({ id: _id, ...command }) => command),
    [{ type: 'set_session_name', name: 'later' }],
  );
  assert.equal(renamer.child.stdin.writableEnded, true);
  assert.equal(session.summary().title, 'later');
});

test('a failed pi session that pi never wrote cannot be renamed', async () => {
  const { session, proc, fakePi } = await startPi();
  proc.exit(1, null);
  await waitFor(() => session.failed, 'the failure');
  await assert.rejects(session.rename('later'), isDomainError('not_found'));
  assert.equal(fakePi.processes.length, 1);
});

test('an image sent in a live pi session opens from the message pi saved', async () => {
  const { session, proc, history, manager } = await startPi();
  session.send('look', [{ mediaType: 'image/png', data: PNG }]);
  session.send('other', [{ mediaType: 'image/png', data: PNG }]);
  await waitFor(() => proc.sent('prompt').length === 2, 'the prompts');
  const image = { type: 'image', data: PNG, mimeType: 'image/png' };
  // pi adds a hint to the text of a message whose image it resized
  const saved = {
    role: 'user',
    content: [{ type: 'text', text: 'look\n\n[resized]' }, image],
    timestamp: 1_798_026_349_541,
  };
  const fromExtension = {
    role: 'user',
    content: [{ type: 'text', text: 'x' }, image],
    timestamp: 7,
  };
  proc.emit(
    { type: 'agent_start' },
    { type: 'message_end', message: fromExtension },
    { type: 'message_end', message: saved },
  );
  await settle();
  await writePiSession(piSessionsDir(ROOT_DIR), {
    id: session.id,
    cwd: WORK_DIR,
    entries: [{ message: fromExtension }, { message: saved }],
  });
  const [look, other] = eventsOf(session)
    .filter((event) => event.type === 'user')
    .map((event) => /** @type {string} */ (event.uuid));
  const transcript = { harness: 'pi', id: session.id, cwd: WORK_DIR };
  assert.equal((await history.loadImage(transcript, look, 0))?.bytes.toString('base64'), PNG);
  assert.equal(await history.loadImage(transcript, other, 0), null);

  manager.close(session.id);
  assert.equal(await history.loadImage(transcript, look, 0), null);
});

test('a pi that cannot start fails the session with the spawn error', async () => {
  const { session, proc } = await startPi();
  proc.child.emit('error', new Error('spawn /opt/pi/bin/pi ENOENT'));
  await waitFor(() => session.failed, 'the failure');
  assert.equal(session.summary().error, 'spawn /opt/pi/bin/pi ENOENT');
});

test('a session that names no harness runs on the default one', async () => {
  /** @type {Record<string, {defaultHarness: import('../../src/server/constants.js').HarnessId | null, harness?: string, expected: string}>} */
  const cases = {
    'no default': { defaultHarness: null, expected: 'claude' },
    'claude by default': { defaultHarness: 'claude', expected: 'claude' },
    'pi by default': { defaultHarness: 'pi', expected: 'pi' },
    'the request wins': { defaultHarness: 'pi', harness: 'claude', expected: 'claude' },
  };
  for (const [name, { defaultHarness, harness, expected }] of Object.entries(cases)) {
    const { manager } = setupManager({ config: { defaultHarness } });
    const session = await manager.create({ harness });
    assert.equal(session.summary().harness, expected, name);
  }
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

/** @param {unknown[]} runs */
const subagentsWidget = (runs) => ({
  type: 'extension_ui_request',
  id: `widget-${Math.random()}`,
  method: 'setWidget',
  widgetKey: 'subagent-async',
  widgetLines: [
    `PI_SUBAGENT_ASYNC_JSON:${JSON.stringify({
      kind: 'pi-subagents.async-status-snapshot',
      version: 1,
      runs,
    })}`,
  ],
});

test('background runs of pi-subagents are background tasks that Stop ends', async () => {
  const { session, proc } = await startPi({}, { prompt: { disposition: 'handled' } });
  proc.emit(
    subagentsWidget([{ id: 'run-1', kind: 'subagent', label: 'reviewer', state: 'running' }]),
  );
  await waitFor(() => session.tasks.length === 1, 'the task');
  assert.deepEqual(
    [session.tasks[0].taskId, session.tasks[0].description, session.summary().status],
    ['run-1', 'reviewer', 'background'],
  );
  assert.equal(
    session.trace.all().filter((entry) => entry.title === 'extension_ui_request').length,
    0,
  );

  await session.stopTask('run-1');
  assert.deepEqual(
    proc.sent('prompt').map(({ id: _id, ...command }) => command),
    [{ type: 'prompt', message: '/subagents-stop run-1' }],
  );
  proc.emit(subagentsWidget([{ id: 'run-1', label: 'reviewer', state: 'stopped' }]));
  await waitFor(() => session.tasks.length === 0, 'the stop');
  assert.equal(session.summary().status, 'idle');

  await assert.rejects(session.stopTask('run-1'), isDomainError('not_found'));
});

test('a stop pi-subagents does not take is refused', async () => {
  const { session, proc } = await startPi({}, { prompt: { disposition: 'started' } });
  proc.emit(subagentsWidget([{ id: 'run-1', label: 'reviewer', state: 'running' }]));
  await waitFor(() => session.tasks.length === 1, 'the task');
  await assert.rejects(session.stopTask('run-1'), /pi did not run \/subagents-stop run-1/);
});

test('a custom message an extension displays is a notice, a hidden one is not', async () => {
  const { session, proc } = await startPi();
  /** @param {boolean} display @param {unknown} content */
  const custom = (display, content) => ({
    type: 'message_end',
    message: { role: 'custom', customType: 'subagent-notify', display, content },
  });
  proc.emit(
    custom(false, 'hidden'),
    custom(true, [{ type: 'text', text: 'Background task\ncompleted' }]),
  );
  await waitFor(() => eventsOf(session).length === 1, 'the notice');
  assert.deepEqual(
    [eventsOf(session)[0].level, eventsOf(session)[0].text],
    ['info', 'Background task completed'],
  );
});
