import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  LOG_REASON_MAX_CHARS,
  MAX_QUEUED_BYTES,
  MAX_QUEUED_MESSAGES,
} from '../../src/server/constants.js';
import { buildChildEnv } from '../../src/server/env.js';
import { isDomainError } from '../helpers/errors.js';
import { eventsOf, findEvent } from '../helpers/events.js';
import { attachment, imageBytes } from '../helpers/images.js';
import {
  CONFIG_DIR,
  ROOT_DIR,
  SECRET,
  STATE_DIR,
  WORK_DIR,
  setupManager,
} from '../helpers/manager.js';
import {
  assistantText,
  assistantToolUse,
  backgroundTasks,
  init,
  planUsage,
  rateLimit,
  result,
  sessionState,
  streamText,
  system,
} from '../helpers/sdk-fixtures.js';
import { settle } from '../helpers/wait.js';

const setup = setupManager;

/** @typedef {import('../../src/server/session.js').LiveSession} LiveSession */
/** @typedef {import('../../src/protocol.js').PermissionMode} PermissionMode */

/** @param {LiveSession} session */
const summaryOf = (session) => session.summary();
/** @param {LiveSession} session */
const eventTypes = (session) => eventsOf(session).map((event) => event.type);

test('new sessions start Claude Code with the exact options', async () => {
  const { env } = buildChildEnv(
    { BROWSER: 'xdg-open', CLAUDECODE: '1', CLAUDE_CODE_MESSAGING_TOKEN: 's' },
    '9',
  );
  const { manager, queries } = setup({ env });
  const session = await manager.create({});
  const { options } = queries[0];
  assert.deepEqual(
    {
      ...options,
      canUseTool: typeof options.canUseTool,
      onElicitation: typeof options.onElicitation,
      stderr: typeof options.stderr,
      hooks: Object.fromEntries(
        Object.entries(options.hooks).map(([event, matchers]) => [
          event,
          /** @type {any[]} */ (matchers).map(({ hooks, timeout }) => [hooks.length, timeout]),
        ]),
      ),
    },
    {
      cwd: WORK_DIR,
      env,
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      includePartialMessages: true,
      includeHookEvents: true,
      agentProgressSummaries: true,
      permissionMode: 'default',
      effort: 'medium',
      allowDangerouslySkipPermissions: false,
      sandbox: { filesystem: { denyRead: [STATE_DIR] } },
      canUseTool: 'function',
      onElicitation: 'function',
      stderr: 'function',
      hooks: { PreToolUse: [[1, undefined]], PermissionDenied: [[1, 3600]] },
      sessionId: session.id,
      disallowedTools: [
        `Read(/${STATE_DIR}/**)`,
        `Edit(/${STATE_DIR}/**)`,
        `Write(/${STATE_DIR}/**)`,
        `NotebookEdit(/${STATE_DIR}/**)`,
        `Edit(/${CONFIG_DIR}/**)`,
        `Write(/${CONFIG_DIR}/**)`,
        `NotebookEdit(/${CONFIG_DIR}/**)`,
        `Bash(*${STATE_DIR}*)`,
        `Bash(*~/state*)`,
        `Bash(*$HOME/state*)`,
        `Bash(*\${HOME}/state*)`,
        `Bash(*${CONFIG_DIR}*)`,
        `Bash(*~/config*)`,
        `Bash(*$HOME/config*)`,
        `Bash(*\${HOME}/config*)`,
        'Bash(*pitwall.sh*)',
        'Bash(*bin/pitwall.js*)',
      ],
    },
  );
  assert.equal(options.env.BROWSER, 'xdg-open');
  assert.equal(options.env.CLAUDECODE, undefined);
  assert.equal(options.env.CLAUDE_CODE_MESSAGING_TOKEN, undefined);
  assert.equal(options.env.CLAUDE_AGENT_SDK_CLIENT_APP, 'pitwall/9');
});

test('resumed sessions pass resume instead of sessionId, honoring flags', async () => {
  const pastId = '11111111-1111-4111-8111-111111111111';
  const { manager, queries } = setup({
    config: { allowBypass: true, claudePath: '/bin/claude', permissionMode: 'plan' },
    agentOptions: {
      past: [{ sessionId: pastId, summary: 'old', lastModified: 1, cwd: WORK_DIR }],
    },
  });
  await manager.create({ resume: pastId, permissionMode: 'acceptEdits' });
  const { options } = queries[0];
  assert.equal(options.resume, pastId);
  assert.equal('sessionId' in options, false);
  assert.equal(options.permissionMode, 'acceptEdits');
  assert.equal(options.allowDangerouslySkipPermissions, true);
  assert.equal(options.pathToClaudeCodeExecutable, '/bin/claude');
});

test('Claude Code stderr is traced and handed to the debug log', async () => {
  const { manager, queries, lines } = setup();
  const session = await manager.create({});
  queries[0].options.stderr('boom\n');
  assert.deepEqual(
    lines.filter((line) => line.includes('boom')),
    [`debug claude[${session.id.slice(0, 8)}] boom`],
  );
  assert.deepEqual(
    session.trace.all().map(({ kind, title, detail }) => [kind, title, detail]),
    [['stderr', 'stderr', 'boom']],
  );
});

test('the default mode comes from the config', async () => {
  const { manager, queries } = setup({ config: { permissionMode: 'plan' } });
  const session = await manager.create({});
  assert.equal(queries[0].options.permissionMode, 'plan');
  assert.equal(summaryOf(session).permissionMode, 'plan');
});

test('pushed user messages are stamped as human input', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'hello' });
  const message = await queries[0].nextUserMessage();
  assert.deepEqual(
    { ...message, uuid: typeof message.uuid },
    {
      type: 'user',
      message: { role: 'user', content: 'hello' },
      parent_tool_use_id: null,
      origin: { kind: 'human' },
      uuid: 'string',
    },
  );
  const uuid = session.send('again');
  assert.equal((await queries[0].nextUserMessage()).uuid, uuid);
  assert.deepEqual(
    eventsOf(session)
      .filter((event) => event.type === 'user')
      .map((event) => event.text),
    ['hello', 'again'],
  );
});

test('the title is the first prompt on one line, cut to 80 characters', async () => {
  const { manager } = setup();
  const session = await manager.create({});
  assert.equal(summaryOf(session).title, 'New session');
  session.send(`first\n  line ${'x'.repeat(200)}`);
  session.send('second');
  const { title } = summaryOf(session);
  assert.equal(title.length, 80);
  assert.ok(title.startsWith('first line xxx'));
});

test('status follows the lifecycle table', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  const [query] = queries;
  assert.equal(summaryOf(session).status, 'idle');

  session.send('go');
  assert.equal(summaryOf(session).status, 'running');

  const asking = query.ask('Bash', { command: 'ls' }, { title: 'Run ls' });
  assert.equal(summaryOf(session).status, 'awaiting');
  assert.equal(summaryOf(session).pending, 1);
  assert.equal(summaryOf(session).attention, 'Bash');

  const requestId = findEvent(session, 'permission_request').requestId;
  session.broker.decide(requestId, { decision: 'allow', scope: 'once' });
  await asking;
  assert.equal(summaryOf(session).status, 'running');
  assert.equal(summaryOf(session).attention, null);

  query.emit(result({ costUsd: 0.25 }));
  await settle();
  const done = summaryOf(session);
  assert.equal(done.status, 'idle');
  assert.equal(done.turns, 1);
  assert.equal(done.costUsd, 0.25);
  assert.equal(eventsOf(session).at(-1)?.type, 'turn_end');
});

test('queued turns keep the session running and session_state_changed overrides', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'a' });
  queries[0].emit(result({ queued: 1 }));
  await settle();
  assert.equal(summaryOf(session).status, 'running');
  queries[0].emit(system({ subtype: 'session_state_changed', state: 'idle' }));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');
  queries[0].emit(system({ subtype: 'session_state_changed', state: 'requires_action' }));
  await settle();
  assert.equal(summaryOf(session).status, 'running');
});

test('main thread output marks a turn Claude Code started without a state change', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'a' });
  const [query] = queries;
  session.send('queued while the turn ends');
  query.emit(result({ queued: 0 }));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');

  query.emit(assistantText({ messageId: 'sub', parent: 'tool-1', text: 'subagent' }));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');

  query.emit(assistantToolUse({ messageId: 'main', toolUseId: 'tool-2', name: 'Bash', input: {} }));
  await settle();
  assert.equal(summaryOf(session).status, 'running');

  query.emit(result({ queued: 0 }));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');
});

test('lastActivityAt moves on send, turn end and permission events only', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  const created = summaryOf(session).lastActivityAt;
  queries[0].emit(init(), ...streamText({ messageId: 'm', chunks: ['x'] }));
  await settle();
  assert.equal(summaryOf(session).lastActivityAt, created);
  session.send('go');
  const afterSend = summaryOf(session).lastActivityAt;
  assert.ok(afterSend > created);
  void queries[0].ask('Bash', {});
  const afterAsk = summaryOf(session).lastActivityAt;
  assert.ok(afterAsk > afterSend);
  queries[0].emit(assistantText({ messageId: 'm', uuid: 'u', text: 'x' }));
  await settle();
  assert.equal(summaryOf(session).lastActivityAt, afterAsk);
  queries[0].emit(result());
  await settle();
  assert.ok(summaryOf(session).lastActivityAt > afterAsk);
});

test('lastTurnEndAt starts at creation and moves on turn end only', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  const created = summaryOf(session).lastTurnEndAt;
  assert.equal(created, summaryOf(session).createdAt);
  session.send('go');
  void queries[0].ask('Bash', {});
  queries[0].emit(assistantText({ messageId: 'm', uuid: 'u', text: 'x' }));
  await settle();
  assert.equal(summaryOf(session).lastTurnEndAt, created);
  queries[0].emit(result());
  await settle();
  assert.ok(summaryOf(session).lastTurnEndAt > created);
});

test('init updates the model, sdk session id and effective mode', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].emit(init({ sessionId: 'sdk-1', model: 'opus', permissionMode: 'acceptEdits' }));
  await settle();
  assert.deepEqual(
    [summaryOf(session).sdkSessionId, summaryOf(session).model, summaryOf(session).permissionMode],
    ['sdk-1', 'opus', 'acceptEdits'],
  );
});

test('an interrupt cancels approvals and marks the turn as interrupted', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'go' });
  const asking = queries[0].ask('Bash', {});
  await session.interrupt();
  assert.equal(queries[0].calls.interrupt, 1);
  assert.equal((await asking).interrupt, true);
  queries[0].emit(result({ subtype: 'error_during_execution', isError: true }));
  await settle();
  const turnEnd = findEvent(session, 'turn_end');
  assert.equal(turnEnd.subtype, 'interrupted');
  assert.equal(turnEnd.ok, false);
  assert.ok(
    eventsOf(session).some((event) => event.type === 'notice' && event.text === 'Interrupted'),
  );

  queries[0].emit(result());
  await settle();
  assert.equal(
    eventsOf(session)
      .filter((event) => event.type === 'turn_end')
      .at(-1)?.subtype,
    'success',
  );
});

test('a rejected interrupt does not mark the next turn as interrupted', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'go' });
  queries[0].interruptError = new Error('transport closed');
  await assert.rejects(session.interrupt(), /transport closed/);
  queries[0].emit(result());
  await settle();
  const turnEnd = findEvent(session, 'turn_end');
  assert.equal(turnEnd.subtype, 'success');
  assert.equal(turnEnd.ok, true);
});

test('an unknown system subtype is debug logged, not shown', async () => {
  const { manager, queries, lines } = setup();
  const session = await manager.create({});
  queries[0].emit(system({ subtype: 'brand_new' }));
  await settle();
  assert.deepEqual(eventTypes(session), []);
  assert.ok(lines.some((line) => /^debug session \S+ ignored system\/brand_new$/.test(line)));
});

test('interrupting an idle session does nothing', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  await session.interrupt();
  assert.equal(queries[0].calls.interrupt, 0);
});

test('setMode reports the mode actually in effect', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  assert.equal(await session.setMode('acceptEdits'), 'acceptEdits');
  queries[0].modeResult = 'plan';
  assert.equal(await session.setMode('auto'), 'plan');
  assert.equal(summaryOf(session).permissionMode, 'plan');
  assert.deepEqual(queries[0].calls.setPermissionMode, ['acceptEdits', 'auto']);
});

test('a mode change forgets the approvals given in the previous one', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  const [query] = queries;
  const toolInput = { command: 'make deploy' };
  const denied = query.runHook(
    'PermissionDenied',
    {
      tool_name: 'Bash',
      tool_input: toolInput,
      tool_use_id: 'tu-1',
      reason: 'Classifier unavailable',
    },
    'tu-1',
  );
  session.broker.decide(findEvent(session, 'permission_request').requestId, {
    decision: 'allow',
    scope: 'once',
  });
  await denied;
  await session.setMode('plan');
  const [output] = await query.runHook('PreToolUse', { tool_name: 'Bash', tool_input: toolInput });
  assert.deepEqual(output, {});
});

test('a mode change that Claude Code refuses keeps the approvals', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  const [query] = queries;
  const toolInput = { command: 'make deploy' };
  const denied = query.runHook(
    'PermissionDenied',
    {
      tool_name: 'Bash',
      tool_input: toolInput,
      tool_use_id: 'tu-1',
      reason: 'Classifier unavailable',
    },
    'tu-1',
  );
  session.broker.decide(findEvent(session, 'permission_request').requestId, {
    decision: 'allow',
    scope: 'once',
  });
  await denied;
  query.modeResult = new Error('nope');
  await assert.rejects(session.setMode('plan'), isDomainError('mode_rejected'));
  const [output] = await query.runHook('PreToolUse', { tool_name: 'Bash', tool_input: toolInput });
  assert.equal(output.hookSpecificOutput.permissionDecision, 'allow');
});

test('a refused mode is a 409 mode_rejected', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].modeResult = new Error('nope');
  await assert.rejects(session.setMode('auto'), isDomainError('mode_rejected'));
  assert.equal(summaryOf(session).permissionMode, 'default');
});

test('a session loads its models and measures the context once, before any message', async () => {
  const pastId = '11111111-1111-4111-8111-111111111111';
  /** @type {Record<string, {resume?: string, prompt?: string}>} */
  const cases = {
    'a new session with nothing sent': {},
    'a new session with a prompt': { prompt: 'go' },
    'a resumed session': { resume: pastId },
  };
  for (const [name, request] of Object.entries(cases)) {
    const { manager, queries } = setup({
      agentOptions: {
        past: [{ sessionId: pastId, summary: 'old', lastModified: 1, cwd: WORK_DIR }],
      },
    });
    const session = await manager.create(request);
    await settle();
    assert.deepEqual(
      session.models.map((option) => [option.value, option.resolved, option.name]),
      [
        ['default', 'claude-opus-5-5', 'Default'],
        ['sonnet', 'claude-sonnet-5-5', 'Sonnet'],
      ],
      name,
    );
    assert.deepEqual(
      summaryOf(session).context,
      { percentage: 12, totalTokens: 24_800, maxTokens: 200_000, autoCompact: true },
      name,
    );

    queries[0].emit(init(), init());
    await settle();
    assert.deepEqual(
      [queries[0].calls.supportedModels, queries[0].calls.contextUsage],
      [1, 1],
      name,
    );
  }
});

test('the cost spent before a restart shows until Claude Code reports the total it carries on from', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ costUsd: 1.25 });
  assert.equal(summaryOf(session).costUsd, 1.25);
  queries[0].emit(result({ costUsd: 1.75 }));
  await settle();
  assert.deepEqual([summaryOf(session).costUsd, session.liveEntry().costUsd], [1.75, 1.75]);
});

test('a restored model is saved for the next restart before the model list applies it', async () => {
  const { manager } = setup({ agentOptions: { models: new Error('no list yet') } });
  const session = await manager.create({ model: 'opus' });
  await settle();
  assert.equal(session.liveEntry().model, 'opus');
});

test('a model list that fails at start is asked again at init', async () => {
  const { manager, queries } = setup({ agentOptions: { models: new Error('not ready') } });
  const session = await manager.create({});
  /** @type {import('../../src/protocol.js').ModelOption[][]} */
  const reported = [];
  session.onModels((models) => reported.push(models));
  await settle();
  assert.equal(session.models.length, 0);

  queries[0].models = [{ value: 'default', displayName: 'Default', description: '' }];
  queries[0].emit(init(), init());
  await settle();
  assert.deepEqual(
    session.models.map((option) => option.value),
    ['default'],
  );
  assert.deepEqual(reported, [session.models]);
  assert.equal(queries[0].calls.supportedModels, 2);
});

test('every turn end measures the context again', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'go' });
  queries[0].emit(init());
  await settle();
  queries[0].contextUsage = { percentage: 60, totalTokens: 120_000, maxTokens: 200_000 };
  queries[0].emit(result());
  await settle();
  assert.equal(summaryOf(session).context?.percentage, 60);
  assert.equal(queries[0].calls.contextUsage, 2);
});

test('a failed measure or model list keeps what was known and lands in the trace', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'go' });
  await settle();
  queries[0].contextUsage = new Error('busy');
  queries[0].emit(result());
  await settle();
  assert.equal(summaryOf(session).context?.percentage, 12);

  const unlisted = setup({
    agentOptions: { models: new Error('no list'), contextUsage: { percentage: 'x' } },
  });
  const other = await unlisted.manager.create({});
  await settle();
  assert.deepEqual([other.models, summaryOf(other).context], [[], null]);
  assert.deepEqual(
    [...session.trace.all(), ...other.trace.all()]
      .filter((entry) => entry.kind === 'error')
      .map(({ title, detail }) => [title, detail]),
    [
      ['context usage failed', 'busy'],
      ['model list failed', 'no list'],
    ],
  );
});

test('the plan limits are read at start, after every turn end and on a rate limit event', async () => {
  const resetsAt = '2026-12-18T15:00:00.000Z';
  const { manager, queries } = setup({
    agentOptions: { usage: planUsage({ five_hour: { utilization: 40, resets_at: resetsAt } }) },
  });
  await manager.create({ prompt: 'go' });
  await settle();
  assert.deepEqual(manager.snapshot().quota, {
    fiveHour: { percent: 40, resetsAt: Date.parse(resetsAt) },
    week: null,
    models: [],
  });

  queries[0].usage = planUsage({ five_hour: { utilization: 55, resets_at: resetsAt } });
  queries[0].emit(result());
  await settle();
  assert.equal(manager.snapshot().quota?.fiveHour?.percent, 55);

  queries[0].usage = planUsage({ five_hour: { utilization: 100, resets_at: resetsAt } });
  queries[0].emit(rateLimit('rejected'));
  await settle();
  assert.equal(manager.snapshot().quota?.fiveHour?.percent, 100);
  assert.deepEqual(queries[0].calls.usage, [
    { skipBehaviors: true },
    { skipBehaviors: true },
    { skipBehaviors: true },
  ]);
});

test('a failed or missing plan usage request keeps what was known', async () => {
  const usage = planUsage({ seven_day: { utilization: 20, resets_at: null } });
  const { manager, queries } = setup({ agentOptions: { usage } });
  const session = await manager.create({ prompt: 'go' });
  await settle();
  queries[0].usage = new Error('offline');
  queries[0].emit(result());
  await settle();
  assert.equal(manager.snapshot().quota?.week?.percent, 20);
  assert.deepEqual(
    session.trace
      .all()
      .filter((entry) => entry.kind === 'error')
      .map(({ title, detail }) => [title, detail]),
    [['plan usage failed', 'offline']],
  );

  const dropped = setup({ agentOptions: { usage: null } });
  await dropped.manager.create({ prompt: 'go' });
  dropped.queries[0].emit(result());
  await settle();
  assert.equal(dropped.manager.snapshot().quota, null);
});

test('a model asked for at the start is picked once Claude Code offers it', async () => {
  const cases = {
    'an offered model': { model: 'sonnet', picked: ['sonnet'] },
    'a model no longer offered': { model: 'haiku', picked: [] },
    'no model': { model: null, picked: [] },
  };
  for (const [name, { model, picked }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    await manager.create({ model });
    queries[0].emit(init());
    await settle();
    assert.deepEqual(queries[0].calls.setModel, picked, name);
  }
});

test('the sessions to resume after a restart follow every change, but not the stop', async () => {
  /** @type {import('../../src/server/live-list.js').LiveEntry[][]} */
  const saved = [];
  const { manager, queries } = setupManager({ onLive: (entries) => saved.push(entries) });
  const kept = await manager.create({ prompt: 'one' });
  const failing = await manager.create({ prompt: 'two' });
  assert.deepEqual(
    saved
      .at(-1)
      ?.map((entry) => entry.id)
      .sort(),
    [kept.id, failing.id].sort(),
  );

  await kept.setMode('plan');
  assert.deepEqual(
    saved.at(-1)?.find((entry) => entry.id === kept.id),
    { id: kept.id, permissionMode: 'plan', model: null, effort: 'medium', costUsd: null },
  );

  queries[1].fail(new Error('process died'));
  await settle();
  assert.deepEqual(
    saved.at(-1)?.map((entry) => entry.id),
    [kept.id],
  );

  const before = saved.length;
  manager.closeAll();
  assert.equal(saved.length, before);
});

test('a session starts once something is sent, and only then is resumed after a restart', async () => {
  const pastId = '11111111-1111-4111-8111-111111111111';
  /** @type {Record<string, {request: {prompt?: string, shell?: boolean, resume?: string}, act?: (session: import('../../src/server/session.js').LiveSession) => void, started: boolean}>} */
  const cases = {
    'nothing sent': { request: {}, started: false },
    'a message sent later': { request: {}, act: (session) => session.send('hello'), started: true },
    'a command sent later': {
      request: {},
      act: (session) => session.send('ls', [], { shell: true }),
      started: true,
    },
    'a prompt': { request: { prompt: 'go' }, started: true },
    'a resume': { request: { resume: pastId }, started: true },
  };
  for (const [name, { request, act, started }] of Object.entries(cases)) {
    /** @type {import('../../src/server/live-list.js').LiveEntry[][]} */
    const saved = [];
    const { manager } = setupManager({
      agentOptions: {
        past: [{ sessionId: pastId, summary: 'old', lastModified: 1, cwd: WORK_DIR }],
      },
      onLive: (entries) => saved.push(entries),
    });
    const session = await manager.create(request);
    act?.(session);
    await settle();
    assert.deepEqual(
      [session.started, summaryOf(session).started, saved.at(-1)?.length],
      [started, started, started ? 1 : 0],
      name,
    );
  }
});

test('setModel switches to an offered model and measures the new window', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].emit(init());
  await settle();
  queries[0].contextUsage = { percentage: 3, totalTokens: 24_800, maxTokens: 1_000_000 };
  assert.equal(await session.setModel('sonnet'), 'sonnet');
  await settle();
  assert.deepEqual(queries[0].calls.setModel, ['sonnet']);
  assert.deepEqual(
    [summaryOf(session).model, summaryOf(session).context?.maxTokens],
    ['sonnet', 1_000_000],
  );
});

test('setModel refuses what the session cannot switch to', async () => {
  /** @type {Record<string, {arrange: (query: any) => void, model: string, code: import('../../src/server/errors.js').DomainErrorCode}>} */
  const cases = {
    'a model the list does not offer': { arrange: () => {}, model: 'haiku', code: 'bad_request' },
    'a model Claude Code refuses': {
      arrange: (query) => {
        query.modelError = new Error('nope');
      },
      model: 'sonnet',
      code: 'model_rejected',
    },
    'a failed session': {
      arrange: (query) => query.fail(new Error('gone')),
      model: 'sonnet',
      code: 'not_live',
    },
  };
  for (const [name, { arrange, model, code }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({});
    queries[0].emit(init());
    await settle();
    arrange(queries[0]);
    await settle();
    await assert.rejects(session.setModel(model), isDomainError(code), name);
    assert.equal(summaryOf(session).model, 'claude-test', name);
  }
});

test('before init, the model is the one Claude Code starts on, and init replaces it', async () => {
  /** @type {Record<string, {env?: Record<string, string>, settings?: Record<string, unknown>, settingsError?: Error, shown: string, traced: boolean}>} */
  const cases = {
    'ANTHROPIC_MODEL first': {
      env: { ANTHROPIC_MODEL: 'claude-env' },
      settings: { model: 'sonnet' },
      shown: 'claude-env',
      traced: false,
    },
    'then the model of the settings': {
      settings: { model: 'sonnet' },
      shown: 'sonnet',
      traced: false,
    },
    'else the default': { shown: 'default', traced: false },
    'a model of the settings that is not clean text': {
      settings: { model: 'son\nnet' },
      shown: 'default',
      traced: false,
    },
    'settings that cannot be read': {
      settingsError: new Error('broken'),
      shown: 'default',
      traced: true,
    },
  };
  for (const [name, { env, settings, settingsError, shown, traced }] of Object.entries(cases)) {
    const { manager, queries } = setup({ env, agentOptions: { settings, settingsError } });
    const session = await manager.create({});
    await settle();
    assert.equal(summaryOf(session).model, shown, name);
    assert.equal(session.liveEntry().model, null, `${name}: a guess is not saved for a restart`);
    assert.equal(
      session.trace.all().some((entry) => entry.title === 'settings read failed'),
      traced,
      name,
    );
    queries[0].emit(init({ model: 'claude-opus-5-5' }));
    await settle();
    assert.deepEqual(
      [summaryOf(session).model, session.liveEntry().model],
      ['claude-opus-5-5', 'claude-opus-5-5'],
      name,
    );
  }
});

test('the effort comes from the start, then from init when it reports one', async () => {
  /** @type {Record<string, {effort: import('../../src/protocol.js').EffortLevel | null, reported?: string | null, option: unknown, shown: string | null}>} */
  const cases = {
    'no effort asked nor reported': { effort: null, option: 'medium', shown: 'medium' },
    'a restored effort': { effort: 'max', option: 'max', shown: 'max' },
    'a level init reports': { effort: null, reported: 'xhigh', option: 'medium', shown: 'xhigh' },
    'init reporting no effort parameter': {
      effort: 'low',
      reported: null,
      option: 'low',
      shown: 'low',
    },
  };
  for (const [name, { effort, reported, option, shown }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({ effort });
    queries[0].emit(init({ effort: reported }));
    await settle();
    assert.deepEqual(
      [queries[0].options.effort, summaryOf(session).effort, session.liveEntry().effort],
      [option, shown, shown],
      name,
    );
  }
});

test('setEffort applies a level the model takes', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].emit(init({ model: 'claude-opus-5-5' }));
  await settle();
  assert.equal(await session.setEffort('max'), 'max');
  assert.deepEqual(
    [queries[0].calls.applyFlagSettings, summaryOf(session).effort],
    [[{ effortLevel: 'max' }], 'max'],
  );
});

test('setEffort refuses what the model of the session cannot take', async () => {
  /** @type {Record<string, {arrange: (query: any) => void, model: string, code: import('../../src/server/errors.js').DomainErrorCode}>} */
  const cases = {
    'a level the model does not take': {
      arrange: () => {},
      model: 'claude-sonnet-5-5',
      code: 'bad_request',
    },
    'a level Claude Code refuses': {
      arrange: (query) => {
        query.settingsError = new Error('nope');
      },
      model: 'claude-opus-5-5',
      code: 'effort_rejected',
    },
    'a failed session': {
      arrange: (query) => query.fail(new Error('gone')),
      model: 'claude-opus-5-5',
      code: 'not_live',
    },
  };
  for (const [name, { arrange, model, code }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({});
    queries[0].emit(init({ model }));
    await settle();
    arrange(queries[0]);
    await settle();
    await assert.rejects(session.setEffort('max'), isDomainError(code), name);
    assert.equal(summaryOf(session).effort, 'medium', name);
  }
});

test('setEffort leaves a model the list does not know to Claude Code', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].emit(init());
  await settle();
  assert.equal(await session.setEffort('max'), 'max');
  assert.deepEqual(queries[0].calls.applyFlagSettings, [{ effortLevel: 'max' }]);
});

test('a throwing iterator fails the session and cancels approvals', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'go' });
  const asking = queries[0].ask('Bash', {});
  queries[0].fail(new Error('process died'));
  await settle();
  assert.deepEqual(
    [summaryOf(session).status, summaryOf(session).error],
    ['failed', 'process died'],
  );
  assert.equal((await asking).interrupt, true);
  assert.ok(eventsOf(session).some((event) => event.type === 'notice' && event.level === 'error'));
  assert.throws(() => session.send('more'), isDomainError('not_live'));
  await assert.rejects(session.setMode('plan'), isDomainError('not_live'));
  assert.equal(queries[0].calls.close, 1);
});

test('an iterator that ends unexpectedly fails the session', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].finish();
  await settle();
  assert.equal(summaryOf(session).status, 'failed');
});

test('closing stops the query, notifies listeners and does not fail the session', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  let gone = 0;
  session.onGone(() => {
    gone += 1;
  });
  const asking = queries[0].ask('Bash', {});
  assert.equal(manager.close(session.id), true);
  await settle();
  assert.equal(queries[0].calls.close, 1);
  assert.equal(gone, 1);
  assert.equal((await asking).interrupt, true);
  assert.notEqual(summaryOf(session).status, 'failed');
  session.close();
  assert.equal(queries[0].calls.close, 1);
});

test('progress outputs reach listeners without entering the log', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  /** @type {object[]} */
  const seen = [];
  const unsubscribe = session.onProgress((data) => seen.push(data));
  queries[0].emit({ type: 'tool_progress', tool_use_id: 't', elapsed_time_seconds: 2 });
  await settle();
  unsubscribe();
  queries[0].emit({ type: 'tool_progress', tool_use_id: 't', elapsed_time_seconds: 3 });
  await settle();
  assert.deepEqual(seen, [{ toolUseId: 't', elapsedSeconds: 2 }]);
  assert.deepEqual(eventTypes(session), []);
});

test('an approval request too large to display is denied with a notice, never shown truncated', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  const result = await queries[0].ask('Bash', { command: 'x'.repeat(200_000) });
  assert.equal(result.behavior, 'deny');
  assert.equal(
    eventsOf(session).some((event) => event.type === 'permission_request'),
    false,
  );
  assert.match(findEvent(session, 'notice').text, /Bash request denied: input too large/);
  assert.equal(session.broker.pendingCount(), 0);
});

test('a request that fits is shown whole and the SDK keeps the original input', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  const input = { command: 'x'.repeat(100_000) };
  const asking = queries[0].ask('Bash', input);
  const request = findEvent(session, 'permission_request');
  assert.equal(request.truncated, undefined);
  assert.equal(request.input.command.length, 100_000);
  session.broker.decide(request.requestId, { decision: 'allow', scope: 'once' });
  assert.equal((await asking).updatedInput.command.length, 100_000);
});

test('images become content blocks and the log keeps only their metadata', async () => {
  const png = attachment('image/png');
  const jpeg = attachment('image/jpeg', 40);
  const block = (/** @type {import('../../src/protocol.js').ImageAttachment} */ image) => ({
    type: 'image',
    source: { type: 'base64', media_type: image.mediaType, data: image.data },
  });
  const cases = {
    'text and images': {
      text: 'look',
      images: [png, jpeg],
      content: [block(png), block(jpeg), { type: 'text', text: 'look' }],
      meta: [
        { mediaType: 'image/png', bytes: imageBytes('image/png').length },
        { mediaType: 'image/jpeg', bytes: imageBytes('image/jpeg', 40).length },
      ],
      title: 'look',
    },
    'images only': {
      text: '',
      images: [png],
      content: [block(png)],
      meta: [{ mediaType: 'image/png', bytes: imageBytes().length }],
      title: 'New session',
    },
    'text only': { text: 'plain', images: [], content: 'plain', meta: undefined, title: 'plain' },
  };
  for (const [name, { text, images, content, meta, title }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({});
    session.send(text, images);
    assert.deepEqual((await queries[0].nextUserMessage()).message, { role: 'user', content }, name);
    const event = findEvent(session, 'user');
    assert.deepEqual(event.images, meta, name);
    assert.equal(event.text, text, name);
    assert.equal(summaryOf(session).title, title, name);
    assert.equal(JSON.stringify(eventsOf(session)).includes(png.data), false, name);
  }
});

test('files become text blocks after the typed text and the log keeps only their metadata', async () => {
  const config = { name: 'config.json', text: '{"token": "hidden"}' };
  const fileBlock = {
    type: 'text',
    text: '<attached-file name="config.json">\n{"token": "hidden"}\n</attached-file>',
  };
  const cases = {
    'text and a file': {
      text: 'read it',
      attachments: [config],
      content: [{ type: 'text', text: 'read it' }, fileBlock],
      title: 'read it',
    },
    'a file only': {
      text: '',
      attachments: [config],
      content: [fileBlock],
      title: 'New session',
    },
  };
  for (const [name, { text, attachments, content, title }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({});
    session.send(text, attachments);
    assert.deepEqual((await queries[0].nextUserMessage()).message, { role: 'user', content }, name);
    const event = findEvent(session, 'user');
    assert.deepEqual(event.files, [{ name: 'config.json', bytes: 19 }], name);
    assert.equal(event.images, undefined, name);
    assert.equal(summaryOf(session).title, title, name);
    assert.equal(JSON.stringify(eventsOf(session)).includes('hidden'), false, name);
  }
});

test('a first prompt can carry images and files', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({
    prompt: '',
    images: [attachment()],
    files: [{ name: 'a.yaml', text: 'a: 1' }],
  });
  const { message } = await queries[0].nextUserMessage();
  assert.deepEqual(
    message.content.map((/** @type {{type: string}} */ block) => block.type),
    ['image', 'text'],
  );
  assert.equal(findEvent(session, 'user').images.length, 1);
  assert.deepEqual(findEvent(session, 'user').files, [{ name: 'a.yaml', bytes: 4 }]);
});

test('the session starts in the directory it was given', async () => {
  const { manager, queries } = setup();
  const nested = join(ROOT_DIR, 'work');
  const session = await manager.create({ cwd: nested });
  assert.equal(queries[0].options.cwd, nested);
  assert.equal(summaryOf(session).cwd, nested);
  assert.ok(queries[0].options.disallowedTools.includes(`Read(/${STATE_DIR}/**)`));
});

test('background tasks keep an idle session in the background state', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  /** @type {object[][]} */
  const seen = [];
  session.onTasks((tasks) => seen.push(tasks));
  session.send('go');
  queries[0].emit(backgroundTasks([{ id: 'bash-1', description: 'npm run dev' }]));
  await settle();
  assert.equal(summaryOf(session).status, 'running');
  assert.equal(summaryOf(session).backgroundTasks, 1);

  queries[0].emit(result(), sessionState('idle'));
  await settle();
  assert.equal(summaryOf(session).status, 'background');
  assert.deepEqual(
    session.tasks.map(({ taskId, kind, description, status }) => [
      taskId,
      kind,
      description,
      status,
    ]),
    [['bash-1', 'shell', 'npm run dev', 'running']],
  );

  queries[0].emit(sessionState('running'));
  await settle();
  assert.equal(summaryOf(session).status, 'running');

  queries[0].emit(backgroundTasks([]), result(), sessionState('idle'));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');
  assert.equal(summaryOf(session).backgroundTasks, 0);
  assert.deepEqual(
    seen.map((tasks) => tasks.length),
    [1, 0],
  );
});

test('a rename goes to the running Claude Code, or to the transcript when none can take it', async () => {
  const pastId = '11111111-1111-4111-8111-111111111111';
  /** @type {Record<string, {arrange: (query: any) => void, control: number, file: number}>} */
  const cases = {
    'a running session': { arrange: () => {}, control: 1, file: 0 },
    'a Claude Code without the control request': {
      arrange: (query) => delete query.renameSession,
      control: 0,
      file: 1,
    },
    'a failed session': {
      arrange: (query) => query.fail(new Error('process died')),
      control: 0,
      file: 1,
    },
  };
  for (const [name, { arrange, control, file }] of Object.entries(cases)) {
    const { manager, queries, mutations } = setup({
      agentOptions: {
        past: [{ sessionId: pastId, summary: 'old', lastModified: 1, cwd: WORK_DIR }],
      },
    });
    const session = await manager.create({ resume: pastId });
    arrange(queries[0]);
    await settle();
    await session.rename('new name');
    assert.equal(queries[0].calls.rename.length, control, name);
    assert.deepEqual(
      mutations.map((entry) => [entry.action, entry.sessionId, entry.options.dir]),
      file === 0 ? [] : [['rename', pastId, WORK_DIR]],
      name,
    );
    assert.equal(summaryOf(session).title, 'new name', name);
  }
});

test('a rename keeps the first message from naming the session', async () => {
  const { manager } = setup();
  const session = await manager.create({});
  await session.rename('picked');
  session.send('a message that would make a title');
  assert.equal(summaryOf(session).title, 'picked');
});

test('a failed session has no background tasks left', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].emit(backgroundTasks([{ id: 'bash-1' }]));
  await settle();
  queries[0].fail(new Error('process died'));
  await settle();
  assert.deepEqual(session.tasks, []);
  assert.equal(summaryOf(session).backgroundTasks, 0);
  assert.equal(summaryOf(session).status, 'failed');
});

test('a background task is stopped only while it is listed and the session is live', async () => {
  /** @type {Record<string, {taskId: string, fail: boolean, error: import('../../src/server/errors.js').DomainError['code']|null, calls: string[]}>} */
  const cases = {
    'a listed task': { taskId: 'bash-1', fail: false, error: null, calls: ['bash-1'] },
    'a task not in the list': { taskId: 'bash-9', fail: false, error: 'not_found', calls: [] },
    'a failed session': { taskId: 'bash-1', fail: true, error: 'not_live', calls: [] },
  };
  for (const [name, { taskId, fail, error, calls }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({});
    queries[0].emit(backgroundTasks([{ id: 'bash-1' }]));
    await settle();
    if (fail) {
      queries[0].fail(new Error('process died'));
      await settle();
    }
    if (error === null) {
      await session.stopTask(taskId);
    } else {
      await assert.rejects(session.stopTask(taskId), isDomainError(error), name);
    }
    assert.deepEqual(queries[0].calls.stopTask, calls, name);
  }
});

test('only a running turn or a pending request can be interrupted', async () => {
  const cases = {
    idle: { prepare: async () => {}, calls: 0 },
    'background work only': {
      prepare: async (/** @type {any} */ query) => {
        query.emit(backgroundTasks([{ id: 'bash-1' }]));
        await settle();
      },
      calls: 0,
    },
    'running turn': {
      prepare: async (/** @type {any} */ query) => {
        query.emit(sessionState('running'));
        await settle();
      },
      calls: 1,
    },
  };
  for (const [name, { prepare, calls }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({});
    await prepare(queries[0]);
    await session.interrupt();
    assert.equal(queries[0].calls.interrupt, calls, name);
  }
});

test('the trace records raw messages, tool calls, hooks and server errors', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].emit(
    init({ model: 'opus', permissionMode: 'auto' }),
    ...streamText({ messageId: 'm', chunks: ['secret answer'] }),
    assistantToolUse({
      messageId: 'm2',
      toolUseId: 't1',
      name: 'Bash',
      input: { command: 'cat /etc/shadow' },
    }),
    system({
      subtype: 'hook_response',
      hook_event: 'PreToolUse',
      hook_name: 'PreToolUse:Bash',
      outcome: 'success',
      exit_code: 0,
    }),
    result(),
  );
  await settle();
  const ask = queries[0].ask('Bash', { command: 'ls' });
  session.broker.decide(findEvent(session, 'permission_request').requestId, {
    decision: 'deny',
    scope: 'once',
  });
  await ask;
  queries[0].fail(new Error('process died'));
  await settle();
  const lines = session.trace.all();
  assert.deepEqual(
    lines.map(({ kind, title, detail }) => [kind, title, detail]),
    [
      ['sdk', 'system/init', 'model opus, mode auto, 0 tools'],
      ['sdk', 'assistant', 'tool_use x1'],
      ['tool', 'Bash', 'requested'],
      ['hook', 'PreToolUse PreToolUse:Bash', 'success exit 0'],
      ['sdk', 'result/success', '1 turns, 1200 ms'],
      ['tool', 'Bash', 'asked the user'],
      ['tool', 'Bash', 'denied by user'],
      ['error', 'session failed', 'process died'],
    ],
  );
  assert.deepEqual(
    lines.map(({ seq }) => seq),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.equal(JSON.stringify(lines).includes('secret answer'), false);
  assert.equal(JSON.stringify(lines).includes('/etc/shadow'), false);
});

test('the trace never shows the access token', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].options.stderr(`connecting with ${SECRET}\n`);
  assert.equal(JSON.stringify(session.trace.all()).includes(SECRET), false);
  assert.equal(session.trace.all()[0].detail, 'connecting with [redacted]');
});

/** @param {LiveSession} session */
const turnEnds = (session) => eventsOf(session).filter((event) => event.type === 'turn_end');

test('only an error result after an interrupt request is labelled interrupted', async () => {
  const cases = {
    'error result': {
      message: () => result({ subtype: 'error_during_execution', isError: true }),
      subtype: 'interrupted',
      ok: false,
    },
    'success that beat the interrupt': { message: () => result(), subtype: 'success', ok: true },
  };
  for (const [name, { message, subtype, ok }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({ prompt: 'go' });
    await session.interrupt();
    queries[0].emit(message());
    await settle();
    assert.deepEqual(
      turnEnds(session).map((event) => [event.subtype, event.ok]),
      [[subtype, ok]],
      name,
    );
  }
});

test('an idle report clears the interrupt request so that a later failure keeps its subtype', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({ prompt: 'go' });
  await session.interrupt();
  queries[0].emit(sessionState('idle'));
  await settle();
  session.send('next');
  queries[0].emit(result({ subtype: 'error_during_execution', isError: true }));
  await settle();
  assert.deepEqual(
    turnEnds(session).map((event) => event.subtype),
    ['error_during_execution'],
  );
});

test('Esc reaches Claude Code while a send is still on its way', async () => {
  const cases = {
    'a stale idle report after the send': { steps: [sessionState('idle')], calls: 1 },
    'idle after the turn started': {
      steps: [sessionState('running'), sessionState('idle')],
      calls: 0,
    },
    'idle after the turn ended': { steps: [result(), sessionState('idle')], calls: 0 },
  };
  for (const [name, { steps, calls }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({});
    session.send('go');
    queries[0].emit(...steps);
    await settle();
    await session.interrupt();
    assert.equal(queries[0].calls.interrupt, calls, name);
  }
});

test('messages that wait for Claude Code are capped by count and by bytes', async () => {
  const { manager } = setup();
  const session = await manager.create({});
  for (let i = 0; i < MAX_QUEUED_MESSAGES; i += 1) {
    session.send(`message ${i}`);
  }
  const before = eventsOf(session).length;
  assert.throws(() => session.send('one too many'), isDomainError('queue_full'));
  assert.equal(eventsOf(session).length, before);

  const heavy = await manager.create({});
  heavy.send('x'.repeat(MAX_QUEUED_BYTES - 10));
  assert.throws(() => heavy.send('x'.repeat(11)), isDomainError('queue_full'));
  heavy.send('x'.repeat(10));
});

test('queued counts the messages behind the running turn, as Claude Code reports them', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  assert.equal(summaryOf(session).queued, 0);
  session.send('first');
  assert.equal(summaryOf(session).queued, 0);
  session.send('second');
  session.send('third');
  assert.equal(summaryOf(session).queued, 2);

  const steps = [
    { name: 'a result with two turns left', message: result({ queued: 2 }), queued: 1 },
    { name: 'a result with one turn left', message: result({ queued: 1 }), queued: 0 },
    { name: 'a result with nothing left', message: result({ queued: 0 }), queued: 0 },
  ];
  for (const { name, message, queued } of steps) {
    queries[0].emit(message);
    await settle();
    assert.equal(summaryOf(session).queued, queued, name);
  }

  session.send('fourth');
  session.send('fifth');
  queries[0].emit(sessionState('idle'));
  await settle();
  assert.equal(summaryOf(session).queued, 0, 'idle');
});

test('room opens as Claude Code takes the messages: a result, its queue count and idle', async () => {
  const cases = {
    'idle clears everything': { message: sessionState('idle'), waiting: 0 },
    'a result with nothing queued': { message: result({ queued: 0 }), waiting: 0 },
    'a result with two still queued': { message: result({ queued: 2 }), waiting: 2 },
    'a result without a count frees one': { message: result(), waiting: MAX_QUEUED_MESSAGES - 1 },
  };
  for (const [name, { message, waiting }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create({});
    for (let i = 0; i < MAX_QUEUED_MESSAGES; i += 1) {
      session.send(`message ${i}`);
    }
    queries[0].emit(message);
    await settle();
    for (let i = waiting; i < MAX_QUEUED_MESSAGES; i += 1) {
      session.send(`again ${i}`);
    }
    assert.throws(() => session.send('full'), isDomainError('queue_full'), name);
  }
});

test('a failure while closing is not logged, traced or turned into a failed session', async () => {
  const { manager, queries, lines } = setup();
  const session = await manager.create({});
  queries[0].fail(new Error('pipe closed'));
  session.close();
  await settle();
  assert.deepEqual(
    lines.filter((line) => line.startsWith('warn')),
    [],
  );
  assert.deepEqual(session.trace.all(), []);
  assert.equal(session.failed, false);
});

test('the failure log is scrubbed and clipped while the trace keeps the scrubbed text', async () => {
  const { manager, queries, lines } = setup();
  const session = await manager.create({});
  const token = 'sk-ant-api03-abcdefghijklmnop';
  queries[0].fail(new Error(`${SECRET} ${token} ${'x'.repeat(2_000)}`));
  await settle();
  const [warning] = lines.filter((line) => line.startsWith('warn'));
  const shown = warning.slice(warning.indexOf('failed: ') + 'failed: '.length);
  assert.equal(shown.length, LOG_REASON_MAX_CHARS);
  assert.ok(shown.startsWith('[redacted] [redacted] xxx'));
  assert.equal(warning.includes(SECRET), false);
  const traced = JSON.stringify(session.trace.all());
  assert.equal(traced.includes(SECRET) || traced.includes(token), false);
});

test('Claude Code starts in the mode asked for, else in the configured default', async () => {
  /** @type {Record<string, {config: PermissionMode, asked?: PermissionMode, started: PermissionMode}>} */
  const cases = {
    configured: { config: 'plan', started: 'plan' },
    'asked for': { config: 'plan', asked: 'acceptEdits', started: 'acceptEdits' },
  };
  for (const [name, { config, asked, started }] of Object.entries(cases)) {
    const { manager, queries } = setup({ config: { permissionMode: config } });
    const session = await manager.create({ permissionMode: asked });
    const [{ options }] = queries;
    assert.equal(options.permissionMode, started, name);
    assert.equal(summaryOf(session).permissionMode, started, name);
  }
});

test('the mode that Claude Code reports replaces the one it was started in', async () => {
  const { manager, queries } = setup({ config: { permissionMode: 'plan' } });
  const session = await manager.create({});
  assert.equal(summaryOf(session).permissionMode, 'plan');
  queries[0].emit(init({ permissionMode: 'auto' }));
  await settle();
  assert.equal(summaryOf(session).permissionMode, 'auto');
});

test('the sandbox of Claude Code may not read the state directory or a socket outside it', async () => {
  const outside = join(ROOT_DIR, 'elsewhere.sock');
  const cases = {
    'socket in the state directory': {
      socketPath: join(STATE_DIR, 'tunnel.sock'),
      denied: [STATE_DIR],
    },
    'socket elsewhere': { socketPath: outside, denied: [STATE_DIR, outside] },
    'no socket': { socketPath: null, denied: [STATE_DIR] },
  };
  for (const [name, { socketPath, denied }] of Object.entries(cases)) {
    const { manager, queries } = setup({ config: { socketPath } });
    await manager.create({});
    const { sandbox } = queries[0].options;
    assert.deepEqual(sandbox, { filesystem: { denyRead: denied } }, name);
    assert.equal('enabled' in sandbox, false, name);
  }
});

test('the MCP panel stops with the session, closed or failed', async () => {
  const cases = {
    closed: (/** @type {LiveSession} */ session, /** @type {any} */ _query) => session.close(),
    failed: (/** @type {LiveSession} */ _session, /** @type {any} */ query) =>
      query.fail(new Error('process died')),
  };
  for (const [name, stop] of Object.entries(cases)) {
    const { manager, queries, mcp } = setup();
    mcp.servers = [{ name: 'files', status: 'connected' }];
    const session = await manager.create({});
    /** @type {object[]} */
    const seen = [];
    session.mcp.onChange((servers) => seen.push(servers));
    stop(session, queries[0]);
    await settle();
    const statusCalls = mcp.calls.status;
    const unwatch = session.mcp.watch();
    await settle();
    await session.mcp.refresh();
    unwatch();
    assert.deepEqual(seen, [], name);
    assert.equal(mcp.calls.status, statusCalls + 1, name);
  }
});

test('the branch of the session directory is read at start and after every turn', async () => {
  const branches = ['main', 'main', 'feat/x'];
  /** @type {string[]} */
  const reads = [];
  const { manager, queries } = setup({
    readBranch: async (cwd) => {
      reads.push(cwd);
      return branches[reads.length - 1] ?? null;
    },
  });
  const session = await manager.create({});
  await settle();
  assert.equal(summaryOf(session).gitBranch, 'main');
  queries[0].emit(result());
  await settle();
  assert.equal(summaryOf(session).gitBranch, 'main');
  queries[0].emit(result());
  await settle();
  assert.equal(summaryOf(session).gitBranch, 'feat/x');
  assert.deepEqual(reads, [WORK_DIR, WORK_DIR, WORK_DIR]);
});

test('a branch read that lands after a newer one is dropped', async () => {
  /** @type {((branch: string) => void)[]} */
  const pending = [];
  const { manager, queries } = setup({
    readBranch: () =>
      new Promise((resolve) => {
        pending.push(resolve);
      }),
  });
  const session = await manager.create({});
  queries[0].emit(result());
  await settle();
  pending[1]('newer');
  await settle();
  pending[0]('older');
  await settle();
  assert.equal(summaryOf(session).gitBranch, 'newer');
});

test('a message that cannot be handled is traced and the session carries on', async () => {
  const { manager, queries } = setup();
  const session = await manager.create({});
  queries[0].emit(/** @type {any} */ (null));
  queries[0].emit(assistantText({ messageId: 'm', uuid: 'u', text: 'still here' }));
  await settle();
  assert.equal(session.failed, false);
  assert.equal(queries[0].calls.close, 0);
  assert.ok(session.trace.all().some((entry) => entry.title === 'message handling failed'));
  assert.ok(eventsOf(session).some((event) => event.type === 'text'));
});

test('a malformed model list or context usage is traced, not thrown', async () => {
  const { manager } = setup({ agentOptions: { models: {}, contextUsage: null } });
  const session = await manager.create({});
  await settle();
  const titles = session.trace.all().map((entry) => entry.title);
  assert.ok(titles.includes('model list failed'));
  assert.ok(titles.includes('context usage failed'));
  assert.equal(session.failed, false);
});

test('a closed session refuses to send, rename or list skills with a domain error', async () => {
  const { manager } = setup();
  const session = await manager.create({});
  manager.close(session.id);
  assert.throws(() => session.send('hi'), isDomainError('not_live'));
  await assert.rejects(session.rename('title'), isDomainError('not_live'));
  await assert.rejects(session.skills(), isDomainError('not_live'));
});
