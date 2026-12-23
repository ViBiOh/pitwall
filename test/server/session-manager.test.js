import assert from 'node:assert/strict';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { MAX_QUEUED_BYTES, MAX_SESSIONS } from '../../src/server/constants.js';
import { isDomainError } from '../helpers/errors.js';
import { eventsOf } from '../helpers/session-events.js';
import { ROOT_DIR, WORK_DIR, setupManager } from '../helpers/manager.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { init, result } from '../helpers/sdk-fixtures.js';
import { settle, waitFor } from '../helpers/wait.js';

const OLD_ID = '22222222-2222-4222-8222-222222222222';

/**
 * @param {string} uuid
 * @param {string} text
 */
const userMessage = (uuid, text) => ({
  type: 'user',
  uuid,
  session_id: OLD_ID,
  message: { role: 'user', content: text },
  parent_tool_use_id: null,
});
/**
 * @param {string} uuid
 * @param {string} text
 */
const assistantMessage = (uuid, text) => ({
  type: 'assistant',
  uuid,
  session_id: OLD_ID,
  message: { id: `msg-${uuid}`, role: 'assistant', content: [{ type: 'text', text }] },
  parent_tool_use_id: null,
});

/** @param {import('../helpers/fake-agent.js').FakeAgentOptions} [agentOptions] */
const setup = (agentOptions) => setupManager({ agentOptions });

const pastEntry = { sessionId: OLD_ID, summary: 'Old chat', lastModified: 5, cwd: WORK_DIR };

test('resume fills the log with history, then the resumed notice, then live events', async () => {
  const { manager, queries } = setup({
    past: [pastEntry],
    messages: { [OLD_ID]: [userMessage('u1', 'hi'), assistantMessage('a1', 'hello')] },
  });
  const session = await manager.create({ resume: OLD_ID, prompt: 'continue' });
  assert.equal(session.id, OLD_ID);
  assert.equal(session.summary().title, 'Old chat');
  queries[0].emit(result());
  await settle();
  assert.deepEqual(
    eventsOf(session).map((event) => [event.seq, event.type, event.ts === 0 ? 'history' : 'live']),
    [
      [1, 'user', 'history'],
      [2, 'text', 'history'],
      [3, 'notice', 'live'],
      [4, 'user', 'live'],
      [5, 'turn_end', 'live'],
    ],
  );
  assert.equal(eventsOf(session)[2].text, 'Resumed session');
});

test('a trimmed history prefill is reported as trimmed', async () => {
  const messages = Array.from({ length: 2_100 }, (_item, i) => userMessage(`u${i}`, `m${i}`));
  const { manager } = setup({ past: [pastEntry], messages: { [OLD_ID]: messages } });
  const session = await manager.create({ resume: OLD_ID });
  assert.equal(session.trimmed, true);
  assert.equal(eventsOf(session).filter((event) => event.type === 'user').length, 2_000);
});

test('a new session runs in the default directory unless one is given', async () => {
  const project = join(ROOT_DIR, 'given');
  await mkdir(project);
  const cases = {
    'default directory': { request: {}, expected: WORK_DIR },
    'given directory': { request: { cwd: project }, expected: project },
    'path with dot segments': { request: { cwd: join(project, '..', 'given') }, expected: project },
  };
  for (const [name, { request, expected }] of Object.entries(cases)) {
    const { manager, queries } = setup();
    const session = await manager.create(request);
    assert.equal(session.summary().cwd, expected, name);
    assert.equal(queries[0].options.cwd, expected, name);
  }
});

test('a symlink inside the root resolves to its real directory', async () => {
  const real = join(ROOT_DIR, 'real');
  await mkdir(real);
  await symlink(real, join(ROOT_DIR, 'link'));
  const { manager } = setup();
  const session = await manager.create({ cwd: join(ROOT_DIR, 'link') });
  assert.equal(session.summary().cwd, real);
});

test('a directory outside the root, a file or a missing path is a 400', async (t) => {
  const outside = await makeTmpDir(t);
  await symlink(outside, join(ROOT_DIR, 'escape'));
  await writeFile(join(ROOT_DIR, 'plain.txt'), 'x');
  const cases = {
    outside,
    'symlink out of the root': join(ROOT_DIR, 'escape'),
    'dot dot out of the root': join(ROOT_DIR, '..'),
    'sibling with the root as prefix': `${ROOT_DIR}-sibling`,
    file: join(ROOT_DIR, 'plain.txt'),
    missing: join(ROOT_DIR, 'nope'),
  };
  for (const [name, cwd] of Object.entries(cases)) {
    const { manager, queries } = setup();
    await assert.rejects(manager.create({ cwd }), isDomainError('bad_request'), name);
    assert.equal(queries.length, 0, name);
    assert.equal(manager.snapshot().sessions.length, 0, name);
  }
});

test('a resumed session keeps its own directory', async () => {
  const project = join(ROOT_DIR, 'resumed');
  await mkdir(project);
  const { manager, queries } = setup({
    past: [{ ...pastEntry, cwd: project }],
    messages: { [OLD_ID]: [] },
  });
  const session = await manager.create({ resume: OLD_ID });
  assert.equal(session.summary().cwd, project);
  assert.equal(queries[0].options.cwd, project);
});

test('the history of a resumed session is read from its own directory only', async () => {
  const project = join(ROOT_DIR, 'scoped');
  await mkdir(project);
  const { manager, infoCalls, messageCalls } = setup({
    past: [{ ...pastEntry, cwd: project }],
    messages: { [OLD_ID]: [] },
  });
  await manager.create({ resume: OLD_ID });
  assert.deepEqual(
    infoCalls.map(({ options }) => options),
    [{}, { dir: project }],
  );
  assert.deepEqual(messageCalls, [{ sessionId: OLD_ID, options: { dir: project } }]);
});

test('a directory that changes while the history loads is refused before the spawn', async (t) => {
  const outside = await makeTmpDir(t);
  const elsewhere = join(ROOT_DIR, 'elsewhere');
  await mkdir(elsewhere);
  /** @type {Record<string, (project: string) => Promise<void>>} */
  const swaps = {
    deleted: (project) => rm(project, { recursive: true }),
    'replaced by a link out of the root': async (project) => {
      await rm(project, { recursive: true });
      await symlink(outside, project);
    },
    'replaced by a link to another project': async (project) => {
      await rm(project, { recursive: true });
      await symlink(elsewhere, project);
    },
  };
  for (const [name, swap] of Object.entries(swaps)) {
    const project = join(ROOT_DIR, `swapped-${name.replaceAll(' ', '-')}`);
    await mkdir(project);
    const { manager, agent, queries } = setup({
      past: [{ ...pastEntry, cwd: project }],
      messages: { [OLD_ID]: [] },
    });
    agent.getSessionMessages = async () => {
      await swap(project);
      return [];
    };
    await assert.rejects(manager.create({ resume: OLD_ID }), isDomainError('bad_request'), name);
    assert.equal(queries.length, 0, name);
    assert.equal(manager.snapshot().sessions.length, 0, name);
  }
});

test('resuming a session from outside the root or a deleted directory is a 404', async (t) => {
  const outside = await makeTmpDir(t);
  const cases = {
    outside,
    deleted: join(ROOT_DIR, 'deleted'),
  };
  for (const [name, cwd] of Object.entries(cases)) {
    const { manager } = setup({ past: [{ ...pastEntry, cwd }] });
    await assert.rejects(manager.create({ resume: OLD_ID }), isDomainError('not_found'), name);
  }
});

test('resuming an unknown session is a 404', async () => {
  const { manager } = setup({ past: [] });
  await assert.rejects(manager.create({ resume: OLD_ID }), isDomainError('not_found'));
});

test('resuming a live session is a 409 even before it has a transcript', async () => {
  const { manager } = setup({ past: [] });
  const live = await manager.create({});
  await assert.rejects(manager.create({ resume: live.id }), isDomainError('already_live'));
});

test('resuming a failed session replaces it', async () => {
  const { manager, queries } = setup({ past: [pastEntry], messages: { [OLD_ID]: [] } });
  const first = await manager.create({ resume: OLD_ID });
  queries[0].fail(new Error('dead'));
  await settle();
  assert.equal(first.summary().status, 'failed');
  const second = await manager.create({ resume: OLD_ID });
  assert.notEqual(second, first);
  assert.equal(manager.get(OLD_ID), second);
  assert.equal(queries[0].calls.close >= 1, true);
  assert.equal(manager.snapshot().sessions.length, 1);
});

test('one live session more than MAX_SESSIONS is a 429', async () => {
  const { manager } = setup();
  for (let i = 0; i < MAX_SESSIONS; i += 1) {
    await manager.create({});
  }
  await assert.rejects(manager.create({}), isDomainError('too_many_sessions'));
  const [first] = manager.snapshot().sessions;
  manager.close(first.id);
  await manager.create({});
});

test('the snapshot is sorted newest first and close reports unknown ids', async () => {
  const { manager } = setup();
  const older = await manager.create({});
  const newer = await manager.create({});
  assert.deepEqual(
    manager.snapshot().sessions.map((summary) => summary.id),
    [newer.id, older.id],
  );
  assert.equal(manager.close('missing'), false);
  assert.deepEqual(manager.ids(), new Set([older.id, newer.id]));
});

test('a restored session that fails stays in the saved list until it is closed', async () => {
  const restoredId = '33000000-0000-4000-8000-000000000000';
  const goneId = '34000000-0000-4000-8000-000000000000';
  /** @type {import('../../src/server/live-list.js').LiveEntry[][]} */
  const saved = [];
  const { manager, queries } = setupManager({
    agentOptions: { past: [{ ...pastEntry, sessionId: restoredId }] },
    restoreSettleMs: 0,
    onLive: (entries) => saved.push(entries),
  });
  const entry = {
    harness: 'claude',
    cwd: null,
    title: null,
    permissionMode: /** @type {const} */ ('default'),
    model: null,
    effort: null,
    costUsd: null,
  };
  assert.equal(
    await manager.restore(
      [
        { id: goneId, ...entry },
        { id: restoredId, ...entry },
      ],
      ['default'],
    ),
    true,
  );
  const fresh = await manager.create({ prompt: 'hello' });
  const ids = () =>
    saved
      .at(-1)
      ?.map((item) => item.id)
      .sort();
  assert.deepEqual(ids(), [restoredId, fresh.id].sort());

  queries[0].fail(new Error('not signed in'));
  queries[1].fail(new Error('process died'));
  await settle();
  assert.equal(manager.get(restoredId)?.failed, true);
  assert.deepEqual(ids(), [restoredId]);

  manager.close(restoredId);
  assert.deepEqual(ids(), []);
});

test('a restore resumes the first session alone, then waits until closeAll ends it', async () => {
  const ids = [
    '30000000-0000-4000-8000-000000000000',
    '31000000-0000-4000-8000-000000000000',
    '32000000-0000-4000-8000-000000000000',
  ];
  const cases = {
    'the first entry': { entries: ids, resumed: ids[0] },
    'an entry after one that cannot be restored': {
      entries: [OLD_ID, ...ids.slice(1)],
      resumed: ids[1],
    },
  };
  for (const [name, { entries, resumed }] of Object.entries(cases)) {
    const { manager, queries } = setupManager({
      agentOptions: {
        past: ids.map((sessionId) => ({ ...pastEntry, sessionId })),
      },
      restoreSettleMs: 60_000,
    });
    const restoring = manager.restore(
      entries.map((sessionId) => ({
        id: sessionId,
        harness: 'claude',
        cwd: null,
        title: null,
        permissionMode: 'default',
        model: null,
        effort: null,
        costUsd: null,
      })),
      ['default'],
    );
    await waitFor(() => queries.length === 1, name);
    await settle();
    assert.equal(queries.length, 1, name);
    assert.equal(queries[0].options.resume, resumed, name);

    manager.closeAll();
    assert.equal(await restoring, false, name);
    assert.equal(queries.length, 1, name);
  }
});

test('closeAll closes every query', async () => {
  const { manager, queries } = setup();
  await manager.create({});
  await manager.create({});
  manager.closeAll();
  assert.deepEqual(
    queries.map((query) => query.calls.close),
    [1, 1],
  );
  assert.equal(manager.snapshot().sessions.length, 0);
});

test('a session nothing was sent to is closed once no stream has followed it for a while', async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {Record<string, {arrange: (manager: ReturnType<typeof setupManager>['manager'], sessionId: string) => void, closed: boolean}>} */
  const cases = {
    'never followed': { arrange: () => {}, closed: true },
    followed: {
      arrange: (manager, sessionId) => {
        manager.watch(sessionId);
      },
      closed: false,
    },
    'followed for long, then left': {
      arrange: (manager, sessionId) => {
        const stop = manager.watch(sessionId);
        mock.timers.tick(5_000);
        stop();
      },
      closed: true,
    },
    'left by one of two streams': {
      arrange: (manager, sessionId) => {
        manager.watch(sessionId);
        manager.watch(sessionId)();
      },
      closed: false,
    },
    'sent to, then left': {
      arrange: (manager, sessionId) => {
        manager.get(sessionId)?.send('hello');
        manager.watch(sessionId)();
      },
      closed: false,
    },
  };
  for (const [name, { arrange, closed }] of Object.entries(cases)) {
    const { manager } = setupManager({ unstartedIdleMs: 1_000 });
    const { id } = await manager.create({});
    arrange(manager, id);
    mock.timers.tick(999);
    assert.notEqual(manager.get(id), undefined, name);
    mock.timers.tick(1);
    assert.equal(manager.get(id) === undefined, closed, name);
  }
});

test('summary notifications are coalesced to one per interval', async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  const { manager } = setup();
  /** @type {number[]} */
  const received = [];
  manager.onSummaries((data) => received.push(data.sessions.length));
  const session = await manager.create({});
  session.send('a');
  session.send('b');
  assert.deepEqual(received, []);
  mock.timers.tick(99);
  assert.deepEqual(received, []);
  mock.timers.tick(1);
  assert.deepEqual(received, [1]);
  session.send('c');
  mock.timers.tick(100);
  assert.deepEqual(received, [1, 1]);
});

test('a change to the past sessions raises historyRevision and notifies subscribers', async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  const { manager } = setup();
  assert.deepEqual(manager.snapshot(), { sessions: [], historyRevision: 0, quota: null });
  /** @type {number[]} */
  const revisions = [];
  manager.onSummaries((data) => revisions.push(data.historyRevision));
  manager.bumpHistoryRevision();
  manager.bumpHistoryRevision();
  assert.equal(manager.snapshot().historyRevision, 2);
  assert.deepEqual(revisions, []);
  mock.timers.tick(100);
  assert.deepEqual(revisions, [2]);
});

test('unsubscribed callbacks stop receiving summaries', async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  const { manager } = setup();
  /** @type {number[]} */
  const received = [];
  const unsubscribe = manager.onSummaries(() => received.push(1));
  unsubscribe();
  await manager.create({});
  mock.timers.tick(200);
  assert.deepEqual(received, []);
});

/** @returns {{promise: Promise<void>, open: () => void}} */
function gate() {
  /** @type {() => void} */
  let open = () => {};
  const promise = new Promise((resolve) => {
    open = () => resolve(undefined);
  });
  return { promise, open };
}

/**
 * Holds the nth call of a method until the gate is opened.
 * @param {any} target
 * @param {string} method
 * @param {number} [nth]
 */
function holdCall(target, method, nth = 1) {
  const hold = gate();
  const original = target[method].bind(target);
  let calls = 0;
  const state = { reached: false, open: hold.open };
  target[method] = async (/** @type {any[]} */ ...args) => {
    calls += 1;
    if (calls === nth) {
      state.reached = true;
      await hold.promise;
    }
    return original(...args);
  };
  return state;
}

test('closeAll while a create is in flight spawns nothing and fails the create', async () => {
  /** @type {Record<string, {request: object, hold: (ctx: ReturnType<typeof setup> & {root: any}) => ReturnType<typeof holdCall>}>} */
  const cases = {
    'while the history of a resume loads': {
      request: { resume: OLD_ID },
      hold: ({ agent }) => holdCall(agent, 'getSessionMessages'),
    },
    'while the directory of a new session resolves': {
      request: {},
      hold: ({ root }) => holdCall(root, 'resolve', 1),
    },
    'right before the session is built': {
      request: {},
      hold: ({ root }) => holdCall(root, 'resolve', 2),
    },
    'right before a resumed session is built': {
      request: { resume: OLD_ID },
      hold: ({ root }) => holdCall(root, 'resolve', 2),
    },
  };
  for (const [name, { request, hold }] of Object.entries(cases)) {
    const ctx = /** @type {any} */ (
      setupManager({ agentOptions: { past: [pastEntry], messages: { [OLD_ID]: [] } } })
    );
    const held = hold(ctx);
    const creating = ctx.manager.create(request);
    const outcome = assert.rejects(creating, isDomainError('shutting_down'), name);
    await waitFor(() => held.reached, name);
    ctx.manager.closeAll();
    held.open();
    await outcome;
    assert.equal(ctx.queries.length, 0, name);
    assert.deepEqual(ctx.manager.ids(), new Set(), name);
    ctx.manager.lock(OLD_ID)();
  }
});

test('the last free slot goes to one of two creates that passed the first check together', async () => {
  const ctx = /** @type {any} */ (setupManager());
  for (let i = 0; i < MAX_SESSIONS - 1; i += 1) {
    await ctx.manager.create({});
  }
  const held = holdCall(ctx.root, 'resolve', 1);
  const first = ctx.manager.create({});
  await waitFor(() => held.reached, 'the first create to stop at its directory check');
  const second = await ctx.manager.create({});
  held.open();
  await assert.rejects(first, isDomainError('too_many_sessions'));
  assert.equal(ctx.manager.get(second.id), second);
  assert.equal(ctx.manager.snapshot().sessions.length, MAX_SESSIONS);
});

test('nothing can be created once closeAll has run', async () => {
  const { manager, queries } = setup({ past: [pastEntry], messages: { [OLD_ID]: [] } });
  manager.closeAll();
  for (const request of [{}, { resume: OLD_ID }, { prompt: 'hi' }]) {
    await assert.rejects(manager.create(request), isDomainError('shutting_down'));
  }
  assert.equal(queries.length, 0);
});

test('a resume claims the session id until it is built or has failed', async () => {
  const ctx = setupManager({ agentOptions: { past: [pastEntry], messages: { [OLD_ID]: [] } } });
  const held = holdCall(ctx.agent, 'getSessionMessages');
  const resuming = ctx.manager.create({ resume: OLD_ID });
  await waitFor(() => held.reached, 'the history to be read');
  assert.throws(() => ctx.manager.lock(OLD_ID), isDomainError('session_busy'));
  await assert.rejects(ctx.manager.create({ resume: OLD_ID }), isDomainError('session_busy'));
  held.open();
  const session = await resuming;
  assert.equal(ctx.queries.length, 1);
  assert.throws(() => ctx.manager.lock(OLD_ID), isDomainError('session_live'));
  await assert.rejects(ctx.manager.create({ resume: OLD_ID }), isDomainError('already_live'));
  assert.equal(ctx.manager.get(OLD_ID), session);
});

test('two resumes of one session at once give one session and one refusal', async () => {
  const { manager, queries } = setup({ past: [pastEntry], messages: { [OLD_ID]: [] } });
  const outcomes = await Promise.allSettled([
    manager.create({ resume: OLD_ID }),
    manager.create({ resume: OLD_ID }),
  ]);
  assert.deepEqual(
    outcomes.map(({ status }) => status),
    ['fulfilled', 'rejected'],
  );
  const refusal = /** @type {PromiseRejectedResult} */ (outcomes[1]).reason;
  assert.equal(['session_busy', 'already_live'].includes(refusal.code), true);
  assert.equal(queries.length, 1);
  assert.equal(manager.snapshot().sessions.length, 1);
});

test('a failed create gives the session id back', async (t) => {
  const outside = await makeTmpDir(t);
  /** @type {Record<string, (ctx: ReturnType<typeof setup>) => void>} */
  const breakers = {
    'unknown session': (ctx) => {
      ctx.agent.getSessionInfo = async () => undefined;
    },
    'unreadable history': (ctx) => {
      ctx.agent.getSessionMessages = async () => {
        throw new Error('EIO');
      };
    },
    'directory that left the root': (ctx) => {
      ctx.agent.getSessionInfo = async () => ({ ...pastEntry, cwd: outside });
    },
  };
  for (const [name, breakIt] of Object.entries(breakers)) {
    const ctx = setup({ past: [pastEntry], messages: { [OLD_ID]: [] } });
    breakIt(ctx);
    await assert.rejects(ctx.manager.create({ resume: OLD_ID }), Error, name);
    ctx.manager.lock(OLD_ID)();
  }
});

test('a failed session still counts as live for a lock, and a resume replaces it', async () => {
  const { manager, queries } = setup({ past: [pastEntry], messages: { [OLD_ID]: [] } });
  await manager.create({ resume: OLD_ID });
  queries[0].fail(new Error('dead'));
  await settle();
  assert.throws(() => manager.lock(OLD_ID), isDomainError('session_live'));
  const second = await manager.create({ resume: OLD_ID });
  assert.equal(manager.get(OLD_ID), second);
  assert.equal(second.failed, false);
});

test('a lock holds the id against other locks until it is released, once', async () => {
  const { manager } = setup({ past: [pastEntry], messages: { [OLD_ID]: [] } });
  const release = manager.lock(OLD_ID);
  assert.throws(() => manager.lock(OLD_ID), isDomainError('session_busy'));
  await assert.rejects(manager.create({ resume: OLD_ID }), isDomainError('session_busy'));
  release();
  release();
  manager.lock(OLD_ID)();
  assert.equal((await manager.create({ resume: OLD_ID })).id, OLD_ID);
});

test('the cached project list is dropped when a session opens or closes and when the past changes', async () => {
  const ctx = setupManager({});
  let dropped = 0;
  const invalidate = ctx.history.invalidateProjects;
  ctx.history.invalidateProjects = () => {
    dropped += 1;
    invalidate();
  };
  const session = await ctx.manager.create({});
  assert.equal(dropped, 1);
  ctx.manager.close(session.id);
  assert.equal(dropped, 2);
  ctx.manager.close('missing');
  assert.equal(dropped, 2);
  ctx.manager.bumpHistoryRevision();
  assert.equal(dropped, 3);
  await assert.rejects(ctx.manager.create({ cwd: join(ROOT_DIR, 'nope') }), Error);
  assert.equal(dropped, 3);
});

test('a session that Claude Code renamed cannot be resumed a second time', async () => {
  const { manager, queries } = setup({ past: [pastEntry], messages: { [OLD_ID]: [] } });
  const live = await manager.create({});
  queries[0].emit(init({ sessionId: OLD_ID }));
  await waitFor(() => live.transcriptId === OLD_ID, 'the transcript id');
  await assert.rejects(manager.create({ resume: OLD_ID }), isDomainError('already_live'));
  assert.throws(() => manager.lock(OLD_ID), isDomainError('session_live'));
});

test('a resume that cannot start keeps the failed session and closes its own Claude Code', async () => {
  const { manager, queries } = setup({ past: [pastEntry], messages: { [OLD_ID]: [] } });
  const first = await manager.create({ resume: OLD_ID });
  queries[0].fail(new Error('dead'));
  await settle();
  await assert.rejects(
    manager.create({ resume: OLD_ID, prompt: 'x'.repeat(MAX_QUEUED_BYTES + 1) }),
    isDomainError('queue_full'),
  );
  assert.equal(manager.get(OLD_ID), first);
  assert.equal(queries[1].calls.close, 1);
});
