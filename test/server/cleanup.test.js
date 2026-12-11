import assert from 'node:assert/strict';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCleanup } from '../../src/server/cleanup.js';
import {
  CLEANUP_MAX_IDS,
  CLEANUP_MAX_SCAN,
  CLEANUP_MAX_SESSIONS,
  MS_PER_DAY,
  RECENT_MS,
} from '../../src/server/constants.js';
import { createHistory } from '../../src/server/history.js';
import { createProjectRoot } from '../../src/server/project-root.js';
import { createSessionManager } from '../../src/server/session-manager.js';
import { isDomainError } from '../helpers/errors.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { createRecordingLogger } from '../helpers/app.js';
import { makeFileTmpDir } from '../helpers/tmp.js';
import { waitFor } from '../helpers/wait.js';

const NOW = 1_000 * MS_PER_DAY;
const ROOT = await makeFileTmpDir();
const OUTSIDE = await makeFileTmpDir();
const PROJECT_A = join(ROOT, 'a');
const PROJECT_B = join(ROOT, 'b');
await mkdir(PROJECT_A);
await mkdir(PROJECT_B);

/** @param {number} index */
const idOf = (index) => `${index.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;

/**
 * @param {number} index
 * @param {object} [extra]
 */
const row = (index, extra = {}) => ({
  sessionId: idOf(index),
  summary: `s${index}`,
  cwd: PROJECT_A,
  lastModified: NOW - 30 * MS_PER_DAY,
  ...extra,
});

/**
 * The sessions in `live` are rows of `past` that were resumed, so the cleanup meets the same
 * locks and liveness as in the server.
 * @param {object} [options]
 * @param {any[]} [options.past]
 * @param {number[]} [options.live]
 * @param {boolean} [options.liveNew] also open a session that the disk knows nothing about
 * @param {number[]} [options.failDelete]
 * @param {number[]} [options.refuseDelete]
 * @param {string} [options.projectsDir]
 */
async function setup({
  past = [],
  live = [],
  liveNew = false,
  failDelete = [],
  refuseDelete = [],
  projectsDir = join(ROOT, 'none'),
} = {}) {
  const fake = createFakeAgent({
    past,
    failDelete: new Set(failDelete.map(idOf)),
    refuseDelete: new Set(refuseDelete.map(idOf)),
  });
  const { log, lines } = createRecordingLogger();
  const root = createProjectRoot(ROOT);
  const history = createHistory({ agent: fake.agent, root, now: () => NOW });
  const manager = createSessionManager({
    agent: fake.agent,
    config: {
      cwd: ROOT,
      home: ROOT,
      stateRoot: join(ROOT, 'state'),
      configDir: join(ROOT, 'config'),
      socketPath: null,
      allowBypass: false,
      claudePath: null,
      permissionMode: 'default',
      effort: 'medium',
    },
    env: {},
    history,
    root,
    secrets: [],
    log: createRecordingLogger().log,
    now: () => NOW,
  });
  for (const index of live) {
    await manager.create({ resume: idOf(index) });
  }
  const unknownLiveId = liveNew ? (await manager.create({})).id : null;
  const changes = { count: 0 };
  const cleanup = createCleanup({
    agent: fake.agent,
    history,
    liveIds: () => manager.ids(),
    lock: (sessionId) => manager.lock(sessionId),
    onChange: () => {
      changes.count += 1;
    },
    log,
    projectsDir,
  });
  return { ...fake, past, cleanup, manager, lines, changes, unknownLiveId };
}

test('archive and unarchive act in the checked directory and tell the clients', async () => {
  const { cleanup, past, mutations, lines, changes } = await setup({ past: [row(1)] });
  await cleanup.archive(idOf(1), true);
  assert.equal(past[0].archived, true);
  await cleanup.archive(idOf(1), false);
  assert.equal(past[0].archived, false);
  assert.deepEqual(
    mutations.map(({ action, options }) => [action, options]),
    [
      ['archive', { dir: PROJECT_A }],
      ['unarchive', { dir: PROJECT_A }],
    ],
  );
  assert.deepEqual(lines, ['info history archive: 1 session', 'info history unarchive: 1 session']);
  assert.equal(changes.count, 2);
});

test('remove deletes the session for good', async () => {
  const { cleanup, past, mutations, lines, changes } = await setup({ past: [row(1), row(2)] });
  await cleanup.remove(idOf(1));
  assert.deepEqual(
    past.map((item) => item.sessionId),
    [idOf(2)],
  );
  assert.deepEqual(mutations, [
    { action: 'delete', sessionId: idOf(1), options: { dir: PROJECT_A } },
  ]);
  assert.deepEqual(lines, ['info history delete: 1 session']);
  assert.equal(changes.count, 1);
});

test('one session is refused when it is unknown, outside the root, in a gone directory or live', async () => {
  const gone = join(ROOT, 'gone');
  /** @type {Record<string, {past: any[], live?: number[], liveNew?: boolean, code: string}>} */
  const cases = {
    unknown: { past: [], live: [], code: 'not_found' },
    'outside the root': { past: [row(1, { cwd: OUTSIDE })], live: [], code: 'not_found' },
    'a directory that is gone': { past: [row(1, { cwd: gone })], live: [], code: 'not_found' },
    'a live session': { past: [row(1)], live: [1], code: 'session_live' },
    'a live session unknown on disk': { past: [], liveNew: true, code: 'session_live' },
  };
  for (const [name, { past, live = [], liveNew = false, code }] of Object.entries(cases)) {
    const { cleanup, mutations, changes, unknownLiveId } = await setup({ past, live, liveNew });
    const target = unknownLiveId ?? idOf(1);
    for (const act of [
      () => cleanup.archive(target, true),
      () => cleanup.archive(target, false),
      () => cleanup.remove(target),
    ]) {
      await assert.rejects(act(), isDomainError(/** @type {any} */ (code)), name);
    }
    assert.deepEqual(mutations, [], name);
    assert.equal(changes.count, 0, name);
  }
});

test('remove clears the subagent directory that Claude Code failed on, and reports it', async () => {
  const projectsDir = join(await makeFileTmpDir(), 'projects');
  const leftover = join(projectsDir, 'project', idOf(1));
  await mkdir(join(leftover, 'subagents'), { recursive: true });
  const { cleanup, lines, changes } = await setup({ past: [row(1)], failDelete: [1], projectsDir });
  await cleanup.remove(idOf(1));
  assert.deepEqual(await readdir(join(projectsDir, 'project')), []);
  assert.equal(changes.count, 1);
  assert.deepEqual(lines, [
    `warn deleted session ${idOf(1)}, but Claude Code could not remove all of it (ENOTEMPTY: directory not empty); removed 1 leftover directory`,
    'info history delete: 1 session',
  ]);
});

test('remove passes on a failure that left the transcript in place', async () => {
  const { cleanup, past, changes } = await setup({ past: [row(1)], refuseDelete: [1] });
  await assert.rejects(cleanup.remove(idOf(1)), /EACCES/);
  assert.equal(past.length, 1);
  assert.equal(changes.count, 0);
});

const DAY = MS_PER_DAY;
/** @type {Record<string, {past: any[], live?: number[], body: object, expected: number[]}>} */
const SELECTIONS = {
  'older than N days is strict': {
    past: [
      row(1, { lastModified: NOW - 7 * DAY }),
      row(2, { lastModified: NOW - 7 * DAY - 1 }),
      row(3, { lastModified: NOW - 6 * DAY }),
    ],
    body: { action: 'archive', olderThanDays: 7 },
    expected: [2],
  },
  '0 days is every past session': {
    past: [row(1, { lastModified: NOW - RECENT_MS }), row(2, { lastModified: NOW - 1_000_000 })],
    body: { action: 'archive', olderThanDays: 0 },
    expected: [1, 2],
  },
  'a session that may be open in a terminal is left alone': {
    past: [row(1, { lastModified: NOW - RECENT_MS + 1 }), row(2, { lastModified: NOW + 5_000 })],
    body: { action: 'delete', olderThanDays: 0 },
    expected: [],
  },
  'the largest age': {
    past: [
      row(1, { lastModified: NOW - 3_650 * DAY - 1 }),
      row(2, { lastModified: NOW - 3_650 * DAY }),
    ],
    body: { action: 'archive', olderThanDays: 3_650 },
    expected: [1],
  },
  'one project': {
    past: [row(1), row(2, { cwd: PROJECT_B }), row(3)],
    body: { action: 'archive', olderThanDays: 1, cwd: PROJECT_A },
    expected: [1, 3],
  },
  'all projects, but never outside the root or a gone directory': {
    past: [
      row(1),
      row(2, { cwd: PROJECT_B }),
      row(3, { cwd: OUTSIDE }),
      row(4, { cwd: join(ROOT, 'gone') }),
      row(5, { cwd: undefined }),
    ],
    body: { action: 'delete', olderThanDays: 1 },
    expected: [1, 2],
  },
  'live sessions are skipped': {
    past: [row(1), row(2), row(3)],
    live: [2],
    body: { action: 'archive', olderThanDays: 1 },
    expected: [1, 3],
  },
  'archive leaves archived sessions alone, whatever includeArchived says': {
    past: [row(1), row(2, { archived: true }), row(3, { archived: false })],
    body: { action: 'archive', olderThanDays: 1, includeArchived: true },
    expected: [1, 3],
  },
  'delete leaves archived sessions alone by default': {
    past: [row(1), row(2, { archived: true })],
    body: { action: 'delete', olderThanDays: 1 },
    expected: [1],
  },
  'delete takes archived sessions with includeArchived': {
    past: [row(1), row(2, { archived: true })],
    body: { action: 'delete', olderThanDays: 1, includeArchived: true },
    expected: [1, 2],
  },
};

test('cleanup selects sessions by age, project, root, liveness and archived state', async () => {
  for (const [name, { past, live, body, expected }] of Object.entries(SELECTIONS)) {
    for (const dryRun of [true, false]) {
      const { cleanup, mutations, changes, lines } = await setup({
        past: structuredClone(past),
        live,
      });
      const result = await cleanup.run(/** @type {any} */ ({ ...body, dryRun }));
      const label = `${name}${dryRun ? ' (dry run)' : ''}`;
      assert.deepEqual(result, { count: expected.length, ids: expected.map(idOf) }, label);
      assert.deepEqual(
        mutations.map(({ action, sessionId }) => [action, sessionId]),
        dryRun ? [] : expected.map((index) => [/** @type {any} */ (body).action, idOf(index)]),
        label,
      );
      assert.equal(changes.count, !dryRun && expected.length > 0 ? 1 : 0, label);
      const count = `${expected.length} ${expected.length === 1 ? 'session' : 'sessions'}`;
      assert.deepEqual(
        lines,
        [`info history ${/** @type {any} */ (body).action}: ${count}${dryRun ? ' (dry run)' : ''}`],
        label,
      );
    }
  }
});

test('cleanup refuses a project outside the root', async () => {
  const { cleanup } = await setup({ past: [row(1)] });
  for (const cwd of [OUTSIDE, join(ROOT, 'gone')]) {
    await assert.rejects(
      cleanup.run({ action: 'archive', olderThanDays: 1, cwd }),
      isDomainError('bad_request'),
      cwd,
    );
  }
});

test('cleanup caps the sessions it acts on per call and the ids it reports', async () => {
  const past = Array.from({ length: CLEANUP_MAX_SESSIONS + 5 }, (_item, i) => row(i + 1));
  const { cleanup, mutations } = await setup({ past });
  const dry = await cleanup.run({ action: 'archive', olderThanDays: 1, dryRun: true });
  assert.equal(dry.count, CLEANUP_MAX_SESSIONS);
  assert.equal(dry.ids.length, CLEANUP_MAX_IDS);
  assert.deepEqual(dry.ids.slice(0, 2), [idOf(1), idOf(2)]);
  assert.equal(mutations.length, 0);

  const real = await cleanup.run({ action: 'archive', olderThanDays: 1 });
  assert.equal(real.count, CLEANUP_MAX_SESSIONS);
  assert.equal(mutations.length, CLEANUP_MAX_SESSIONS);
  const second = await cleanup.run({ action: 'archive', olderThanDays: 1 });
  assert.equal(second.count, 5);
});

test('cleanup looks at no more than CLEANUP_MAX_SCAN sessions', async () => {
  const recent = Array.from({ length: CLEANUP_MAX_SCAN }, (_item, i) =>
    row(i + 1, { lastModified: NOW - DAY }),
  );
  const { cleanup } = await setup({ past: [...recent, row(CLEANUP_MAX_SCAN + 1)] });
  const result = await cleanup.run({ action: 'archive', olderThanDays: 7, dryRun: true });
  assert.deepEqual(result, { count: 0, ids: [] });
});

test('a session that fails is skipped with a warning and the rest are done', async () => {
  const { cleanup, past, lines, changes } = await setup({
    past: [row(1), row(2), row(3)],
    refuseDelete: [2],
  });
  const result = await cleanup.run({ action: 'delete', olderThanDays: 1 });
  assert.deepEqual(result, { count: 2, ids: [idOf(1), idOf(3)] });
  assert.deepEqual(
    past.map((item) => item.sessionId),
    [idOf(2)],
  );
  assert.deepEqual(lines, [
    `warn history delete skipped ${idOf(2)}: EACCES: permission denied`,
    'info history delete: 2 sessions',
  ]);
  assert.equal(changes.count, 1);
});

test('cleanup of leftovers works for several sessions and leaves other directories', async () => {
  const projectsDir = join(await makeFileTmpDir(), 'projects');
  await Promise.all(
    [1, 2, 3].map((index) => mkdir(join(projectsDir, 'p', idOf(index), 'x'), { recursive: true })),
  );
  const { cleanup } = await setup({
    past: [row(1), row(2), row(3)],
    failDelete: [1, 2],
    projectsDir,
  });
  await cleanup.run({ action: 'delete', olderThanDays: 1 });
  assert.deepEqual(await readdir(join(projectsDir, 'p')), [idOf(3)]);
  await rm(projectsDir, { recursive: true });
});

/**
 * @template [Result=void]
 * @returns {{promise: Promise<Result>, open: (value?: Result) => void}}
 */
function gate() {
  /** @type {(value?: any) => void} */
  let open = () => {};
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

test('a session changed in the last two minutes is refused unless forced, but unarchiving never needs force', async () => {
  const cases = {
    'archive, just inside the window': {
      act: (/** @type {any} */ cleanup, /** @type {boolean} */ force) =>
        cleanup.archive(idOf(1), true, { force }),
      age: RECENT_MS - 1,
      refused: true,
    },
    'archive, at the edge of the window': {
      act: (/** @type {any} */ cleanup, /** @type {boolean} */ force) =>
        cleanup.archive(idOf(1), true, { force }),
      age: RECENT_MS,
      refused: false,
    },
    'delete, just inside the window': {
      act: (/** @type {any} */ cleanup, /** @type {boolean} */ force) =>
        cleanup.remove(idOf(1), { force }),
      age: RECENT_MS - 1,
      refused: true,
    },
    'delete, a day old': {
      act: (/** @type {any} */ cleanup, /** @type {boolean} */ force) =>
        cleanup.remove(idOf(1), { force }),
      age: DAY,
      refused: false,
    },
    'unarchive, just inside the window': {
      act: (/** @type {any} */ cleanup, /** @type {boolean} */ force) =>
        cleanup.archive(idOf(1), false, { force }),
      age: 1,
      refused: false,
    },
  };
  for (const [name, { act, age, refused }] of Object.entries(cases)) {
    for (const force of [false, true]) {
      const { cleanup, mutations, changes } = await setup({
        past: [row(1, { lastModified: NOW - age, archived: true })],
      });
      const label = `${name}${force ? ', forced' : ''}`;
      if (refused && !force) {
        await assert.rejects(act(cleanup, force), isDomainError('recently_active'), label);
        assert.deepEqual(mutations, [], label);
        assert.equal(changes.count, 0, label);
      } else {
        await act(cleanup, force);
        assert.equal(mutations.length, 1, label);
        assert.equal(changes.count, 1, label);
      }
    }
  }
});

test('force does not open the way to a live session', async () => {
  const { cleanup, mutations } = await setup({ past: [row(1)], live: [1] });
  await assert.rejects(cleanup.remove(idOf(1), { force: true }), isDomainError('session_live'));
  await assert.rejects(
    cleanup.archive(idOf(1), true, { force: true }),
    isDomainError('session_live'),
  );
  assert.deepEqual(mutations, []);
});

test('a resume that is loading its history keeps the cleanup away from the session', async () => {
  const { cleanup, manager, agent, mutations } = await setup({ past: [row(1)] });
  const history = gate();
  let reading = false;
  const readMessages = agent.getSessionMessages;
  agent.getSessionMessages = async (...args) => {
    reading = true;
    await history.promise;
    return readMessages(...args);
  };
  const resuming = manager.create({ resume: idOf(1) });
  await waitFor(() => reading, 'the history to be read');
  for (const act of [
    () => cleanup.remove(idOf(1)),
    () => cleanup.archive(idOf(1), true),
    () => cleanup.archive(idOf(1), false),
  ]) {
    await assert.rejects(act(), isDomainError('session_busy'));
  }
  history.open();
  assert.equal((await resuming).id, idOf(1));
  await assert.rejects(cleanup.remove(idOf(1)), isDomainError('session_live'));
  assert.deepEqual(mutations, []);
});

test('a change in flight keeps a resume away from the session, which is free again afterwards', async () => {
  const { cleanup, manager, agent, past } = await setup({ past: [row(1)] });
  const deleting = gate();
  let started = false;
  const deleteSession = agent.deleteSession;
  agent.deleteSession = async (...args) => {
    started = true;
    await deleting.promise;
    return deleteSession(...args);
  };
  const removal = cleanup.remove(idOf(1));
  await waitFor(() => started, 'the deletion to start');
  await assert.rejects(manager.create({ resume: idOf(1) }), isDomainError('session_busy'));
  await assert.rejects(cleanup.remove(idOf(1)), isDomainError('session_busy'));
  deleting.open();
  await removal;
  assert.deepEqual(past, []);
  await assert.rejects(manager.create({ resume: idOf(1) }), isDomainError('not_found'));
});

test('the claim on a session ends when the change fails', async () => {
  const { cleanup, manager } = await setup({
    past: [row(1), row(2, { cwd: join(ROOT, 'gone') })],
    refuseDelete: [1],
  });
  await assert.rejects(cleanup.remove(idOf(1)), /EACCES/);
  await assert.rejects(cleanup.remove(idOf(2)), isDomainError('not_found'));
  for (const index of [1, 2]) {
    manager.lock(idOf(index))();
  }
  assert.equal((await manager.create({ resume: idOf(1) })).id, idOf(1));
});

test('a bulk run skips a session that became live after it listed the sessions', async () => {
  const { cleanup, manager, agent, lines, mutations } = await setup({
    past: [row(1), row(2), row(3)],
  });
  const listing = gate();
  let listed = false;
  const listSessions = agent.listSessions;
  agent.listSessions = async (options) => {
    listed = true;
    await listing.promise;
    return listSessions(options);
  };
  const running = cleanup.run({ action: 'archive', olderThanDays: 1 });
  await waitFor(() => listed, 'the listing to start');
  await manager.create({ resume: idOf(2) });
  listing.open();
  assert.deepEqual(await running, { count: 2, ids: [idOf(1), idOf(3)] });
  assert.deepEqual(
    mutations.map(({ sessionId }) => sessionId),
    [idOf(1), idOf(3)],
  );
  assert.deepEqual(lines, [
    `warn history archive skipped ${idOf(2)}: The session is open: close it first`,
    'info history archive: 2 sessions',
  ]);
});

test('a bulk run skips a session that another change holds and acts on the rest', async () => {
  const { cleanup, manager, lines, changes, mutations } = await setup({
    past: [row(1), row(2)],
  });
  const release = manager.lock(idOf(1));
  const dry = await cleanup.run({ action: 'delete', olderThanDays: 1, dryRun: true });
  assert.deepEqual(dry, { count: 2, ids: [idOf(1), idOf(2)] });
  assert.deepEqual(mutations, []);
  const result = await cleanup.run({ action: 'delete', olderThanDays: 1 });
  assert.deepEqual(result, { count: 1, ids: [idOf(2)] });
  assert.deepEqual(lines.slice(-2), [
    `warn history delete skipped ${idOf(1)}: The session is being resumed or deleted`,
    'info history delete: 1 session',
  ]);
  assert.equal(changes.count, 1);
  release();
});

test('a bulk run that does nothing says nothing changed', async () => {
  const { cleanup, changes, lines } = await setup({ past: [row(1)], refuseDelete: [1] });
  assert.deepEqual(await cleanup.run({ action: 'delete', olderThanDays: 1 }), {
    count: 0,
    ids: [],
  });
  assert.equal(changes.count, 0);
  assert.deepEqual(lines, [
    `warn history delete skipped ${idOf(1)}: EACCES: permission denied`,
    'info history delete: 0 sessions',
  ]);
});

test('remove counts the delete as done when the leftovers cannot be removed', async () => {
  const projectsDir = join(await makeFileTmpDir(), 'projects');
  await writeFile(projectsDir, 'not a directory');
  const { cleanup, lines, changes } = await setup({ past: [row(1)], failDelete: [1], projectsDir });
  await cleanup.remove(idOf(1));
  assert.equal(changes.count, 1);
  assert.match(lines[0], /^warn deleted session .* and the leftovers stay \(ENOTDIR/);
  assert.equal(lines[1], 'info history delete: 1 session');
});

test('a bulk run skips a session that was touched after it listed the sessions', async () => {
  const { cleanup, agent, past, lines, mutations } = await setup({
    past: [row(1), row(2), row(3)],
  });
  const archive = agent.archiveSession;
  agent.archiveSession = async (sessionId, options) => {
    past[1].lastModified = NOW - 10_000;
    return archive(sessionId, options);
  };
  assert.deepEqual(await cleanup.run({ action: 'archive', olderThanDays: 1 }), {
    count: 2,
    ids: [idOf(1), idOf(3)],
  });
  assert.deepEqual(
    mutations.map(({ sessionId }) => sessionId),
    [idOf(1), idOf(3)],
  );
  assert.deepEqual(lines, [
    `warn history archive skipped ${idOf(2)}: it changed since the listing`,
    'info history archive: 2 sessions',
  ]);
});
