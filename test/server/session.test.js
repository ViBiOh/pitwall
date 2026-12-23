import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDomainError } from '../helpers/errors.js';
import { eventsOf, findEvent } from '../helpers/session-events.js';
import { ROOT_DIR, STATE_DIR, WORK_DIR, setupManager } from '../helpers/manager.js';
import {
  assistantText,
  backgroundTasks,
  init,
  planUsage,
  rateLimit,
  result,
  sessionState,
  streamText,
  system,
} from '../helpers/sdk-fixtures.js';
import { startSession } from '../helpers/session.js';
import { settle } from '../helpers/wait.js';
import { statePaths } from '../../src/server/state-paths.js';

/** @typedef {import('../../src/server/session.js').LiveSession} LiveSession */
/** @typedef {import('../../src/protocol.js').PermissionMode} PermissionMode */

/** @param {LiveSession} session */
const summaryOf = (session) => session.summary();
/** @param {LiveSession} session */
const eventTypes = (session) => eventsOf(session).map((event) => event.type);

test('resumed sessions pass resume instead of sessionId, honoring flags', async () => {
  const pastId = '11111111-1111-4111-8111-111111111111';
  const { manager, queries } = setupManager({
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

test('the query options carry the config, the mode and the permission broker', async () => {
  const { session, query } = await startSession(
    { permissionMode: 'acceptEdits' },
    { config: { allowBypass: true, claudePath: '/bin/claude', effort: 'high' } },
  );
  const { options } = query;
  assert.equal(options.permissionMode, 'acceptEdits');
  assert.equal(options.effort, 'high');
  assert.equal(options.allowDangerouslySkipPermissions, true);
  assert.equal(options.pathToClaudeCodeExecutable, '/bin/claude');
  assert.equal(options.sessionId, session.id);
  assert.equal(typeof options.canUseTool, 'function');
  assert.equal(typeof options.onElicitation, 'function');
  assert.equal(options.hooks.PreToolUse[0].hooks.length, 1);
  assert.equal(options.hooks.PermissionDenied[0].hooks.length, 1);
});

test('the default mode comes from the config', async () => {
  const { session, query } = await startSession({}, { config: { permissionMode: 'plan' } });
  assert.equal(query.options.permissionMode, 'plan');
  assert.equal(summaryOf(session).permissionMode, 'plan');
});

test('pushed user messages are stamped as human input', async () => {
  const { session, query } = await startSession({ prompt: 'hello' });
  const message = await query.nextUserMessage();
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
  assert.equal((await query.nextUserMessage()).uuid, uuid);
  assert.deepEqual(
    eventsOf(session)
      .filter((event) => event.type === 'user')
      .map((event) => event.text),
    ['hello', 'again'],
  );
});

test('the title is the first prompt on one line, cut to 80 characters', async () => {
  const { session } = await startSession();
  assert.equal(summaryOf(session).title, 'New session');
  session.send(`first\n  line ${'x'.repeat(200)}`);
  session.send('second');
  const { title } = summaryOf(session);
  assert.equal(title.length, 80);
  assert.ok(title.startsWith('first line xxx'));
});

test('lastActivityAt moves on send, turn end and permission events only', async () => {
  const { session, query } = await startSession();
  const created = summaryOf(session).lastActivityAt;
  query.emit(init(), ...streamText({ messageId: 'm', chunks: ['x'] }));
  await settle();
  assert.equal(summaryOf(session).lastActivityAt, created);
  session.send('go');
  const afterSend = summaryOf(session).lastActivityAt;
  assert.ok(afterSend > created);
  void query.ask('Bash', {});
  const afterAsk = summaryOf(session).lastActivityAt;
  assert.ok(afterAsk > afterSend);
  query.emit(assistantText({ messageId: 'm', uuid: 'u', text: 'x' }));
  await settle();
  assert.equal(summaryOf(session).lastActivityAt, afterAsk);
  query.emit(result());
  await settle();
  assert.ok(summaryOf(session).lastActivityAt > afterAsk);
});

test('lastTurnEndAt starts at creation and moves on turn end only', async () => {
  const { session, query } = await startSession();
  const created = summaryOf(session).lastTurnEndAt;
  assert.equal(created, summaryOf(session).createdAt);
  session.send('go');
  void query.ask('Bash', {});
  query.emit(assistantText({ messageId: 'm', uuid: 'u', text: 'x' }));
  await settle();
  assert.equal(summaryOf(session).lastTurnEndAt, created);
  query.emit(result());
  await settle();
  assert.ok(summaryOf(session).lastTurnEndAt > created);
});

test('init updates the model, sdk session id and effective mode', async () => {
  const { session } = await startSession(
    {},
    { init: { sessionId: 'sdk-1', model: 'opus', permissionMode: 'acceptEdits' } },
  );
  assert.deepEqual(
    [summaryOf(session).sdkSessionId, summaryOf(session).model, summaryOf(session).permissionMode],
    ['sdk-1', 'opus', 'acceptEdits'],
  );
});

test('an unknown system subtype is debug logged, not shown', async () => {
  const { session, query, lines } = await startSession();
  query.emit(system({ subtype: 'brand_new' }));
  await settle();
  assert.deepEqual(eventTypes(session), []);
  assert.ok(lines.some((line) => /^debug session \S+ ignored system\/brand_new$/.test(line)));
});

test('setMode reports the mode actually in effect', async () => {
  const { session, query } = await startSession();
  assert.equal(await session.setMode('acceptEdits'), 'acceptEdits');
  query.modeResult = 'plan';
  assert.equal(await session.setMode('auto'), 'plan');
  assert.equal(summaryOf(session).permissionMode, 'plan');
  assert.deepEqual(query.calls.setPermissionMode, ['acceptEdits', 'auto']);
});

test('a mode change forgets the approvals given in the previous one', async () => {
  const { session, query } = await startSession();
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
  const { session, query } = await startSession();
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
  const { session, query } = await startSession();
  query.modeResult = new Error('nope');
  await assert.rejects(session.setMode('auto'), isDomainError('mode_rejected'));
  assert.equal(summaryOf(session).permissionMode, 'default');
});

test('the plan limits are read at start, after every turn end and on a rate limit event', async () => {
  const resetsAt = '2026-12-18T15:00:00.000Z';
  const { manager, queries } = setupManager({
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
  const { session, query, manager } = await startSession(
    { prompt: 'go' },
    { agentOptions: { usage } },
  );
  await settle();
  query.usage = new Error('offline');
  query.emit(result());
  await settle();
  assert.equal(manager.snapshot().quota?.week?.percent, 20);
  assert.deepEqual(
    session.trace
      .all()
      .filter((entry) => entry.kind === 'error')
      .map(({ title, detail }) => [title, detail]),
    [['plan usage failed', 'offline']],
  );

  const dropped = setupManager({ agentOptions: { usage: null } });
  await dropped.manager.create({ prompt: 'go' });
  dropped.queries[0].emit(result());
  await settle();
  assert.equal(dropped.manager.snapshot().quota, null);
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
    {
      id: kept.id,
      harness: 'claude',
      cwd: kept.cwd,
      title: 'one',
      permissionMode: 'plan',
      model: null,
      effort: 'medium',
      costUsd: null,
    },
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

test('a throwing iterator fails the session and cancels approvals', async () => {
  const { session, query } = await startSession({ prompt: 'go' });
  const asking = query.ask('Bash', {});
  query.fail(new Error('process died'));
  await settle();
  assert.deepEqual(
    [summaryOf(session).status, summaryOf(session).error],
    ['failed', 'process died'],
  );
  assert.equal((await asking).interrupt, true);
  assert.ok(eventsOf(session).some((event) => event.type === 'notice' && event.level === 'error'));
  assert.throws(() => session.send('more'), isDomainError('not_live'));
  await assert.rejects(session.setMode('plan'), isDomainError('not_live'));
  assert.equal(query.calls.close, 1);
});

test('an iterator that ends unexpectedly fails the session', async () => {
  const { session, query } = await startSession();
  query.finish();
  await settle();
  assert.equal(summaryOf(session).status, 'failed');
});

test('closing stops the query, notifies listeners and does not fail the session', async () => {
  const { session, query, manager } = await startSession();
  let gone = 0;
  session.onGone(() => {
    gone += 1;
  });
  const asking = query.ask('Bash', {});
  assert.equal(manager.close(session.id), true);
  await settle();
  assert.equal(query.calls.close, 1);
  assert.equal(gone, 1);
  assert.equal((await asking).interrupt, true);
  assert.notEqual(summaryOf(session).status, 'failed');
  session.close();
  assert.equal(query.calls.close, 1);
});

test('progress outputs reach listeners without entering the log', async () => {
  const { session, query } = await startSession();
  /** @type {object[]} */
  const seen = [];
  const unsubscribe = session.onProgress((data) => seen.push(data));
  query.emit({ type: 'tool_progress', tool_use_id: 't', elapsed_time_seconds: 2 });
  await settle();
  unsubscribe();
  query.emit({ type: 'tool_progress', tool_use_id: 't', elapsed_time_seconds: 3 });
  await settle();
  assert.deepEqual(seen, [{ toolUseId: 't', elapsedSeconds: 2 }]);
  assert.deepEqual(eventTypes(session), []);
});

test('an approval request too large to display is denied with a notice, never shown truncated', async () => {
  const { session, query } = await startSession();
  const result = await query.ask('Bash', { command: 'x'.repeat(200_000) });
  assert.equal(result.behavior, 'deny');
  assert.equal(
    eventsOf(session).some((event) => event.type === 'permission_request'),
    false,
  );
  assert.match(findEvent(session, 'notice').text, /Bash request denied: input too large/);
  assert.equal(session.broker.pendingCount(), 0);
});

test('a request that fits is shown whole and the SDK keeps the original input', async () => {
  const { session, query } = await startSession();
  const input = { command: 'x'.repeat(100_000) };
  const asking = query.ask('Bash', input);
  const request = findEvent(session, 'permission_request');
  assert.equal(request.truncated, undefined);
  assert.equal(request.input.command.length, 100_000);
  session.broker.decide(request.requestId, { decision: 'allow', scope: 'once' });
  assert.equal((await asking).updatedInput.command.length, 100_000);
});

test('the session starts in the directory it was given', async () => {
  const { manager, queries } = setupManager();
  const nested = join(ROOT_DIR, 'work');
  const session = await manager.create({ cwd: nested });
  assert.equal(queries[0].options.cwd, nested);
  assert.equal(summaryOf(session).cwd, nested);
  assert.ok(queries[0].options.disallowedTools.includes(`Read(/${STATE_DIR}/**)`));
});

test('background tasks keep an idle session in the background state', async () => {
  const { session, query } = await startSession();
  /** @type {object[][]} */
  const seen = [];
  session.onTasks((tasks) => seen.push(tasks));
  session.send('go');
  query.emit(backgroundTasks([{ id: 'bash-1', description: 'npm run dev' }]));
  await settle();
  assert.equal(summaryOf(session).status, 'running');
  assert.equal(summaryOf(session).backgroundTasks, 1);

  query.emit(result(), sessionState('idle'));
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

  query.emit(sessionState('running'));
  await settle();
  assert.equal(summaryOf(session).status, 'running');

  query.emit(backgroundTasks([]), result(), sessionState('idle'));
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
      arrange: (query) => (query.canRename = false),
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
    const { manager, queries, mutations } = setupManager({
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
  const { session } = await startSession();
  await session.rename('picked');
  session.send('a message that would make a title');
  assert.equal(summaryOf(session).title, 'picked');
});

test('a failed session has no background tasks left', async () => {
  const { session, query } = await startSession();
  query.emit(backgroundTasks([{ id: 'bash-1' }]));
  await settle();
  query.fail(new Error('process died'));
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
    const { session, query } = await startSession();
    query.emit(backgroundTasks([{ id: 'bash-1' }]));
    await settle();
    if (fail) {
      query.fail(new Error('process died'));
      await settle();
    }
    if (error === null) {
      await session.stopTask(taskId);
    } else {
      await assert.rejects(session.stopTask(taskId), isDomainError(error), name);
    }
    assert.deepEqual(query.calls.stopTask, calls, name);
  }
});

test('a failure while closing is not logged, traced or turned into a failed session', async () => {
  const { session, query, lines } = await startSession();
  query.fail(new Error('pipe closed'));
  session.close();
  await settle();
  assert.deepEqual(
    lines.filter((line) => line.startsWith('warn')),
    [],
  );
  assert.deepEqual(session.trace.all(), []);
  assert.equal(session.failed, false);
});

test('Claude Code starts in the mode asked for, else in the configured default', async () => {
  /** @type {Record<string, {config: PermissionMode, asked?: PermissionMode, started: PermissionMode}>} */
  const cases = {
    configured: { config: 'plan', started: 'plan' },
    'asked for': { config: 'plan', asked: 'acceptEdits', started: 'acceptEdits' },
  };
  for (const [name, { config, asked, started }] of Object.entries(cases)) {
    const { session, queries } = await startSession(
      { permissionMode: asked },
      { config: { permissionMode: config } },
    );
    const [{ options }] = queries;
    assert.equal(options.permissionMode, started, name);
    assert.equal(summaryOf(session).permissionMode, started, name);
  }
});

test('the mode that Claude Code reports replaces the one it was started in', async () => {
  const { session, query } = await startSession({}, { config: { permissionMode: 'plan' } });
  assert.equal(summaryOf(session).permissionMode, 'plan');
  query.emit(init({ permissionMode: 'auto' }));
  await settle();
  assert.equal(summaryOf(session).permissionMode, 'auto');
});

test('the sandbox of Claude Code may not read the state directory or a socket outside it', async () => {
  const outside = join(ROOT_DIR, 'elsewhere.sock');
  const cases = {
    'socket in the state directory': {
      socketPath: statePaths(STATE_DIR).socket,
      denied: [STATE_DIR],
    },
    'socket elsewhere': { socketPath: outside, denied: [STATE_DIR, outside] },
    'no socket': { socketPath: null, denied: [STATE_DIR] },
  };
  for (const [name, { socketPath, denied }] of Object.entries(cases)) {
    const { manager, queries } = setupManager({ config: { socketPath } });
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
    const { manager, queries, mcp } = setupManager();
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
  const { manager, queries } = setupManager({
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
  const { manager, queries } = setupManager({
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
  const { session, query } = await startSession();
  query.emit(/** @type {any} */ (null));
  query.emit(assistantText({ messageId: 'm', uuid: 'u', text: 'still here' }));
  await settle();
  assert.equal(session.failed, false);
  assert.equal(query.calls.close, 0);
  assert.ok(session.trace.all().some((entry) => entry.title === 'message handling failed'));
  assert.ok(eventsOf(session).some((event) => event.type === 'text'));
});

test('a closed session refuses to send, rename or list skills with a domain error', async () => {
  const { session, manager } = await startSession();
  manager.close(session.id);
  assert.throws(() => session.send('hi'), isDomainError('not_live'));
  await assert.rejects(session.rename('title'), isDomainError('not_live'));
  await assert.rejects(session.skills(), isDomainError('not_live'));
});
