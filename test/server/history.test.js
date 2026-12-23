import assert from 'node:assert/strict';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  CLAUDE_HARNESS,
  CLEANUP_BATCH_SIZE,
  HISTORY_MAX_SCAN,
  MAX_CONCURRENT_HISTORY_LOADS,
  MAX_RECENT_PROJECTS,
  MILLIS_PER_DAY,
  RECENT_PROJECTS_CACHE_MS,
  TITLE_MAX_CHARS,
} from '../../src/server/constants.js';
import { isDomainError } from '../helpers/errors.js';
import { entryUuid } from '../../src/server/pi-normalize.js';
import { piSessionsDir, writePiSession } from '../helpers/fake-pi.js';
import { setupManager } from '../helpers/manager.js';
import { makeFileTmpDir, makeTmpDir } from '../helpers/tmp.js';
import { settle, waitFor } from '../helpers/wait.js';

const NOW = 10_000_000;
const ROOT = await makeFileTmpDir();
const PROJECT_A = join(ROOT, 'a');
const PROJECT_B = join(ROOT, 'b');
await mkdir(PROJECT_A);
await mkdir(PROJECT_B);

/** @param {object | undefined} event */
const textOf = (event) => /** @type {{text?: string}} */ (event).text;
/** @param {object | undefined} event */
const uuidOf = (event) => /** @type {{uuid?: string}} */ (event).uuid;
/**
 * @param {number} index
 * @param {object} [extra]
 */
const info = (index, extra = {}) => ({
  sessionId: `id-${index}`,
  summary: `s${index}`,
  lastModified: NOW - index * 1_000_000,
  cwd: PROJECT_A,
  ...extra,
});

/**
 * @param {string} sessionId
 * @param {string} cwd
 */
const claudeTranscript = (sessionId, cwd) => ({ harness: CLAUDE_HARNESS, id: sessionId, cwd });

/**
 * @param {import('../helpers/fake-agent.js').FakeAgentOptions} [agentOptions]
 * @param {() => number} [now]
 */
function setup(agentOptions, now = () => NOW) {
  return setupManager({ rootDir: ROOT, agentOptions, now });
}

test('listPast excludes live ids, pages and reports hasMore', async () => {
  const { history, listCalls } = setup({ past: [info(1), info(2), info(3), info(4)] });
  const page = await history.listPast({ offset: 0, limit: 2, exclude: new Set(['id-1']) });
  assert.deepEqual(
    page.sessions.map((session) => session.id),
    ['id-2', 'id-3'],
  );
  assert.equal(page.hasMore, true);
  assert.deepEqual(listCalls[0], { limit: 4, offset: 0 });

  const last = await history.listPast({ offset: 0, limit: 10, exclude: new Set() });
  assert.equal(last.sessions.length, 4);
  assert.equal(last.hasMore, false);
});

test('a title is one clean line of at most TITLE_MAX_CHARS, whatever harness wrote it', async () => {
  const long = `first line\n${'x'.repeat(TITLE_MAX_CHARS * 2)}`;
  const { history } = setup({
    past: [info(1, { summary: long }), info(2, { summary: '', firstPrompt: undefined })],
  });
  const { sessions } = await history.listPast({ offset: 0, limit: 10, exclude: new Set() });
  assert.equal(sessions[0].title.length, TITLE_MAX_CHARS);
  assert.match(sessions[0].title, /^first line x+…$/);
  assert.equal(sessions[1].title, 'Untitled');
});

test('nextOffset counts the rows consumed so excluded live sessions never shift the next page', async () => {
  const { history } = setup({ past: [info(1), info(2), info(3), info(4)] });
  const exclude = new Set(['id-1']);
  const first = await history.listPast({ offset: 0, limit: 2, exclude });
  assert.equal(first.nextOffset, 3);
  const second = await history.listPast({ offset: first.nextOffset, limit: 2, exclude });
  assert.deepEqual(
    second.sessions.map((session) => session.id),
    ['id-4'],
  );
  assert.equal(second.hasMore, false);
});

test('listPast hides archived sessions by default and can show or isolate them', async () => {
  const { history } = setup({
    past: [
      info(1),
      info(2, { archived: true }),
      info(3, { archived: false }),
      info(4, { archived: true }),
    ],
  });
  /** @type {Record<string, {archived?: 'include' | 'only' | 'exclude', ids: string[], nextOffset: number}>} */
  const cases = {
    'by default': { ids: ['id-1', 'id-3'], nextOffset: 4 },
    exclude: { archived: 'exclude', ids: ['id-1', 'id-3'], nextOffset: 4 },
    only: { archived: 'only', ids: ['id-2', 'id-4'], nextOffset: 4 },
    include: { archived: 'include', ids: ['id-1', 'id-2', 'id-3', 'id-4'], nextOffset: 4 },
  };
  for (const [name, { archived, ids, nextOffset }] of Object.entries(cases)) {
    const page = await history.listPast({ offset: 0, limit: 10, exclude: new Set(), archived });
    assert.deepEqual(
      page.sessions.map((session) => [session.id, session.archived]),
      ids.map((sessionId) => [sessionId, sessionId === 'id-2' || sessionId === 'id-4']),
      name,
    );
    assert.equal(page.nextOffset, nextOffset, name);
  }
});

test('hidden archived rows never shift the next page', async () => {
  const { history } = setup({
    past: [info(1), info(2, { archived: true }), info(3), info(4, { archived: true }), info(5)],
  });
  const first = await history.listPast({ offset: 0, limit: 2, exclude: new Set() });
  assert.deepEqual(
    first.sessions.map((session) => session.id),
    ['id-1', 'id-3'],
  );
  assert.equal(first.hasMore, true);
  const second = await history.listPast({ offset: first.nextOffset, limit: 2, exclude: new Set() });
  assert.deepEqual(
    second.sessions.map((session) => session.id),
    ['id-5'],
  );
});

test('titles fall back from customTitle to summary, firstPrompt and Untitled', async () => {
  const { history } = setup({
    past: [
      info(1, { customTitle: 'custom', firstPrompt: 'fp' }),
      info(2, { summary: '', firstPrompt: 'fp' }),
      info(3, { summary: '' }),
    ],
  });
  const { sessions } = await history.listPast({ offset: 0, limit: 10, exclude: new Set() });
  assert.deepEqual(
    sessions.map((session) => session.title),
    ['custom', 'fp', 'Untitled'],
  );
});

test('recentlyActive is true within 120 seconds, and optional fields default to null', async () => {
  const { history } = setup({
    past: [
      {
        sessionId: 'a',
        summary: 'x',
        cwd: PROJECT_A,
        lastModified: NOW - 119_000,
        gitBranch: 'main',
        createdAt: 5,
      },
      { sessionId: 'b', summary: 'x', cwd: PROJECT_A, lastModified: NOW - 120_000 },
    ],
  });
  const { sessions } = await history.listPast({ offset: 0, limit: 10, exclude: new Set() });
  assert.deepEqual(sessions[0], {
    id: 'a',
    harness: CLAUDE_HARNESS,
    cwd: PROJECT_A,
    title: 'x',
    lastModified: NOW - 119_000,
    createdAt: 5,
    gitBranch: 'main',
    recentlyActive: true,
    archived: false,
  });
  assert.equal(sessions[1].recentlyActive, false);
  assert.equal(sessions[1].archived, false);
  assert.equal(sessions[1].createdAt, null);
  assert.equal(sessions[1].gitBranch, null);
});

test('getPast returns undefined for unknown ids', async () => {
  const { history } = setup({ past: [info(1)] });
  assert.equal((await history.getPast('id-1'))?.title, 's1');
  assert.equal(await history.getPast('nope'), undefined);
});

test('getPast finds the directory, checks it and then reads the session from that directory only', async () => {
  const { history, infoCalls } = setup({ past: [info(1)] });
  assert.equal((await history.getPast('id-1'))?.cwd, PROJECT_A);
  assert.deepEqual(infoCalls, [
    { sessionId: 'id-1', options: {} },
    { sessionId: 'id-1', options: { dir: PROJECT_A } },
  ]);
});

test('a session that is not in the checked directory is unknown', async () => {
  const { history, agent } = setup({ past: [info(1)] });
  agent.getSessionInfo = /** @type {any} */ (
    async (/** @type {string} */ _id, /** @type {{dir?: string}} */ options) =>
      options?.dir ? undefined : info(1)
  );
  assert.equal(await history.getPast('id-1'), undefined);
});

test('loadHistoryEvents reads the messages from the given directory only', async () => {
  const { history, messageCalls } = setup({ messages: { x: [] } });
  await history.loadHistoryEvents(claudeTranscript('x', PROJECT_B));
  assert.deepEqual(messageCalls, [{ sessionId: 'x', options: { dir: PROJECT_B } }]);
});

test('getPast refuses sessions outside the root, without a directory or whose directory is gone', async (t) => {
  const outside = await makeTmpDir(t);
  const cases = {
    outside: { cwd: outside },
    'no directory': { cwd: undefined },
    'directory gone': { cwd: join(ROOT, 'gone') },
  };
  for (const [name, extra] of Object.entries(cases)) {
    const { history } = setup({ past: [info(1, extra)] });
    assert.equal(await history.getPast('id-1'), undefined, name);
  }
});

test('listing without a directory spans every project inside the root', async (t) => {
  const outside = await makeTmpDir(t);
  await symlink(PROJECT_B, join(ROOT, 'b-link'));
  const { history, listCalls } = setup({
    past: [
      info(1, { cwd: PROJECT_B }),
      info(2, { cwd: outside }),
      info(3, { cwd: join(ROOT, 'gone') }),
      info(4, { cwd: undefined }),
      info(5, { cwd: join(ROOT, 'b-link') }),
      info(6),
    ],
  });
  const page = await history.listPast({ offset: 0, limit: 10, exclude: new Set() });
  assert.deepEqual(
    page.sessions.map((session) => [session.id, session.cwd]),
    [
      ['id-1', PROJECT_B],
      ['id-5', PROJECT_B],
      ['id-6', PROJECT_A],
    ],
  );
  assert.equal(page.nextOffset, 6);
  assert.equal(page.hasMore, false);
  assert.equal('dir' in listCalls[0], false);
});

test('listing one directory asks the SDK for exactly that directory', async () => {
  const { history, listCalls } = setup({
    past: [info(1, { cwd: PROJECT_B }), info(2), info(3)],
  });
  const page = await history.listPast({
    offset: 0,
    limit: 10,
    cwd: join(PROJECT_A, '..', 'a'),
    exclude: new Set(),
  });
  assert.deepEqual(
    page.sessions.map((session) => session.id),
    ['id-2', 'id-3'],
  );
  assert.deepEqual(listCalls[0], { dir: PROJECT_A, includeWorktrees: false, limit: 11, offset: 0 });
});

test('listing a directory outside the root or a missing one is a 400', async (t) => {
  const outside = await makeTmpDir(t);
  const cases = { outside, missing: join(ROOT, 'missing'), 'dot dot': join(ROOT, '..') };
  for (const [name, cwd] of Object.entries(cases)) {
    const { history, listCalls } = setup({ past: [info(1)] });
    await assert.rejects(
      history.listPast({ offset: 0, limit: 10, cwd, exclude: new Set() }),
      isDomainError('bad_request'),
      name,
    );
    assert.equal(listCalls.length, 0, name);
  }
});

test('a scan stops at the cap with hasMore, so hostile rows cannot stall a page', async (t) => {
  const outside = await makeTmpDir(t);
  const past = Array.from({ length: HISTORY_MAX_SCAN + 50 }, (_item, i) =>
    info(i, { sessionId: `out-${i}`, cwd: outside }),
  );
  const { history } = setup({ past });
  const page = await history.listPast({ offset: 0, limit: 10, exclude: new Set() });
  assert.deepEqual(page.sessions, []);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextOffset, HISTORY_MAX_SCAN);
});

test('recent projects are distinct, most recent first, inside the root and without favorites', async (t) => {
  const outside = await makeTmpDir(t);
  await symlink(PROJECT_B, join(ROOT, 'b-alias'));
  const { history } = setup({
    past: [
      info(1, { cwd: PROJECT_B }),
      info(2, { cwd: outside }),
      info(3, { cwd: join(ROOT, 'b-alias') }),
      info(4, { cwd: join(ROOT, 'gone') }),
      info(5, { cwd: undefined }),
      info(6),
    ],
  });
  assert.deepEqual(await history.recentProjects(new Set()), [PROJECT_B, PROJECT_A]);
  assert.deepEqual(await history.recentProjects(new Set([PROJECT_B])), [PROJECT_A]);
});

test('recent projects are capped', async () => {
  const dirs = await Promise.all(
    Array.from({ length: MAX_RECENT_PROJECTS + 2 }, async (_item, i) => {
      const dir = join(ROOT, `many-${i}`);
      await mkdir(dir);
      return dir;
    }),
  );
  const { history } = setup({ past: dirs.map((cwd, i) => info(i, { cwd })) });
  assert.deepEqual(await history.recentProjects(new Set()), dirs.slice(0, MAX_RECENT_PROJECTS));
});

test('loadHistoryEvents numbers events, skips system messages and keeps ts 0', async () => {
  const { history } = setup({
    messages: {
      x: [
        {
          type: 'user',
          uuid: 'u',
          message: { role: 'user', content: 'hi' },
          parent_tool_use_id: null,
        },
        { type: 'system', uuid: 's', message: {}, parent_tool_use_id: null },
        {
          type: 'assistant',
          uuid: 'a',
          message: { id: 'm', content: [{ type: 'text', text: 'yo' }] },
          parent_tool_use_id: null,
        },
      ],
    },
  });
  const { events, trimmed } = await history.loadHistoryEvents(claudeTranscript('x', PROJECT_A));
  assert.deepEqual(
    events.map((event) => [event.seq, event.ts, event.type]),
    [
      [1, 0, 'user'],
      [2, 0, 'text'],
    ],
  );
  assert.equal(trimmed, false);
});

test('loadHistoryEvents shows typed prompts only, not the user messages the SDK injected', async () => {
  const user = (/** @type {string} */ uuid, /** @type {object} */ fields) => ({
    type: 'user',
    uuid,
    message: { role: 'user', content: uuid },
    parent_tool_use_id: null,
    ...fields,
  });
  const { history } = setup({
    messages: {
      x: [
        user('summary', { is_meta: true }),
        user('typed', { origin: { kind: 'human' } }),
        user('report', {
          is_meta: true,
          isQueuedCommand: true,
          origin: { kind: 'peer', from: 'a7' },
        }),
        user('injected', { isSynthetic: true }),
      ],
    },
  });
  const { events } = await history.loadHistoryEvents(claudeTranscript('x', PROJECT_A));
  assert.deepEqual(
    events.map((event) => event.type === 'user' && event.text),
    ['typed'],
  );
});

test('loadHistoryEvents keeps only the last 2000 messages and flags trimming', async () => {
  const messages = Array.from({ length: 2_500 }, (_item, i) => ({
    type: 'user',
    uuid: `u${i}`,
    message: { role: 'user', content: `m${i}` },
    parent_tool_use_id: null,
  }));
  const { history } = setup({ messages: { big: messages } });
  const { events, trimmed } = await history.loadHistoryEvents(claudeTranscript('big', PROJECT_A));
  assert.equal(events.length, 2_000);
  assert.equal(textOf(events[0]), 'm500');
  assert.equal(trimmed, true);
});

test('loadHistoryEvents caps the tail by events and bytes', async () => {
  const messages = Array.from({ length: 1_900 }, (_item, i) => ({
    type: 'user',
    uuid: `u${i}`,
    message: { role: 'user', content: 'z'.repeat(100_000) },
    parent_tool_use_id: null,
  }));
  const { history } = setup({ messages: { huge: messages } });
  const { events, trimmed } = await history.loadHistoryEvents(claudeTranscript('huge', PROJECT_A));
  assert.ok(events.length < 100);
  assert.equal(uuidOf(events.at(-1)), 'u1899');
  assert.equal(trimmed, true);
});

test('listPast lists from the newest row with a doubling batch and returns no row twice', async (t) => {
  const outside = await makeTmpDir(t);
  const hostile = Array.from({ length: 6 }, (_item, i) =>
    info(i, { sessionId: `out-${i}`, cwd: outside }),
  );
  const good = [6, 7, 8, 9].map((index) => info(index));
  /** @type {Record<string, {past: object[], offset: number, limit: number, calls: number[], ids: string[], hasMore: boolean, nextOffset: number}>} */
  const cases = {
    'hostile rows from the start': {
      past: [...hostile, ...good],
      offset: 0,
      limit: 2,
      calls: [3, 6, 12],
      ids: ['id-6', 'id-7'],
      hasMore: true,
      nextOffset: 8,
    },
    'hostile rows after an offset': {
      past: [...hostile, ...good],
      offset: 2,
      limit: 2,
      calls: [3, 6, 12],
      ids: ['id-6', 'id-7'],
      hasMore: true,
      nextOffset: 8,
    },
    'the first batch is enough': {
      past: good,
      offset: 0,
      limit: 2,
      calls: [3],
      ids: ['id-6', 'id-7'],
      hasMore: true,
      nextOffset: 2,
    },
    'a full batch ends with one more call': {
      past: [good[0], good[1], { ...good[2], archived: true }],
      offset: 0,
      limit: 2,
      calls: [3, 6],
      ids: ['id-6', 'id-7'],
      hasMore: false,
      nextOffset: 3,
    },
  };
  for (const [name, { past, offset, limit, calls, ids, hasMore, nextOffset }] of Object.entries(
    cases,
  )) {
    const { history, listCalls } = setup({ past });
    const page = await history.listPast({ offset, limit, exclude: new Set() });
    assert.deepEqual(
      listCalls,
      calls.map((size) => ({ limit: offset + size, offset: 0 })),
      name,
    );
    assert.deepEqual(
      page.sessions.map((session) => session.id),
      ids,
      name,
    );
    assert.equal(page.hasMore, hasMore, name);
    assert.equal(page.nextOffset, nextOffset, name);
  }
});

test('listOlderThan keeps the sessions a cleanup may act on', async (t) => {
  const outside = await makeTmpDir(t);
  const clock = 100 * MILLIS_PER_DAY;
  const aged = (/** @type {string} */ sessionId, /** @type {number} */ days, extra = {}) => ({
    sessionId,
    summary: sessionId,
    cwd: PROJECT_A,
    lastModified: clock - days * MILLIS_PER_DAY,
    ...extra,
  });
  const past = [
    { ...aged('fresh', 0), lastModified: clock - 60_000 },
    aged('old-2', 2),
    aged('live', 3),
    aged('old-5', 5),
    aged('elsewhere', 6, { cwd: outside }),
    aged('no-dir', 7, { cwd: undefined }),
    aged('archived-9', 9, { archived: true }),
  ];
  /** @type {Record<string, {days: number, archived: 'include' | 'only' | 'exclude', limit: number, ids: string[]}>} */
  const cases = {
    'every age, never a recent session': {
      days: 0,
      archived: 'exclude',
      limit: 10,
      ids: ['old-2', 'old-5'],
    },
    'older than three days': { days: 3, archived: 'exclude', limit: 10, ids: ['old-5'] },
    'only archived': { days: 0, archived: 'only', limit: 10, ids: ['archived-9'] },
    'archived included': {
      days: 3,
      archived: 'include',
      limit: 10,
      ids: ['old-5', 'archived-9'],
    },
    'the limit': { days: 0, archived: 'exclude', limit: 1, ids: ['old-2'] },
  };
  for (const [name, { days, archived, limit, ids }] of Object.entries(cases)) {
    const { history } = setup({ past }, () => clock);
    const found = await history.listOlderThan({
      olderThanDays: days,
      archived,
      limit,
      exclude: new Set(['live']),
    });
    assert.deepEqual(
      found.map((session) => session.id),
      ids,
      name,
    );
  }
});

test('listOlderThan doubles its batch from offset 0 until the rows run out', async () => {
  const total = CLEANUP_BATCH_SIZE * 2 + 50;
  const past = Array.from({ length: total }, (_item, i) => info(i + 1, { lastModified: 1 }));
  const { history, listCalls } = setup({ past }, () => 10 * MILLIS_PER_DAY);
  const found = await history.listOlderThan({
    olderThanDays: 1,
    archived: 'exclude',
    limit: total + 10,
    exclude: new Set(),
  });
  assert.equal(found.length, total);
  assert.equal(new Set(found.map((session) => session.id)).size, total);
  assert.deepEqual(listCalls, [
    { limit: CLEANUP_BATCH_SIZE, offset: 0 },
    { limit: CLEANUP_BATCH_SIZE * 2, offset: 0 },
    { limit: CLEANUP_BATCH_SIZE * 4, offset: 0 },
  ]);
});

test('recent projects are scanned once per cache period and again after invalidateProjects', async () => {
  let clock = NOW;
  const past = [info(1)];
  const fake = setup({ past }, () => clock);
  /** @type {{advance: number, invalidate?: boolean, scans: number, dirs: string[]}[]} */
  const steps = [
    { advance: 0, scans: 1, dirs: [PROJECT_A] },
    { advance: RECENT_PROJECTS_CACHE_MS - 1, scans: 1, dirs: [PROJECT_A] },
    { advance: 1, scans: 2, dirs: [PROJECT_B, PROJECT_A] },
    { advance: RECENT_PROJECTS_CACHE_MS - 1, scans: 2, dirs: [PROJECT_B, PROJECT_A] },
    { advance: 0, invalidate: true, scans: 3, dirs: [PROJECT_B, PROJECT_A] },
  ];
  for (const [index, { advance, invalidate, scans, dirs }] of steps.entries()) {
    if (index === 2) {
      past.unshift(info(0, { sessionId: 'id-new', cwd: PROJECT_B }));
    }
    clock += advance;
    if (invalidate) {
      fake.history.invalidateProjects();
    }
    assert.deepEqual(await fake.history.recentProjects(new Set()), dirs, `step ${index}`);
    assert.equal(fake.listCalls.length, scans, `step ${index}`);
  }
});

test('the favorites filter applies after the cache, so one scan serves any favorites', async () => {
  const { history, listCalls } = setup({ past: [info(1, { cwd: PROJECT_B }), info(2)] });
  /** @type {Record<string, {exclude: string[], dirs: string[]}>} */
  const cases = {
    'no favorites': { exclude: [], dirs: [PROJECT_B, PROJECT_A] },
    'one favorite': { exclude: [PROJECT_B], dirs: [PROJECT_A] },
    'every project is a favorite': { exclude: [PROJECT_A, PROJECT_B], dirs: [] },
    'back to none': { exclude: [], dirs: [PROJECT_B, PROJECT_A] },
  };
  for (const [name, { exclude, dirs }] of Object.entries(cases)) {
    assert.deepEqual(await history.recentProjects(new Set(exclude)), dirs, name);
  }
  assert.equal(listCalls.length, 1);
});

/** @param {ReturnType<typeof setup>['agent']} agent */
function gateMessages(agent) {
  const original = agent.getSessionMessages;
  /** @type {string[]} */
  const started = [];
  /** @type {Map<string, (() => void)[]>} */
  const opens = new Map();
  agent.getSessionMessages = /** @type {any} */ (
    async (/** @type {string} */ sessionId, /** @type {{dir?: string}} */ options) => {
      started.push(sessionId);
      await new Promise((resolve) => {
        opens.set(sessionId, [...(opens.get(sessionId) ?? []), () => resolve(undefined)]);
      });
      return original(sessionId, options);
    }
  );
  return {
    started,
    release: (/** @type {string} */ sessionId) => {
      for (const open of opens.get(sessionId) ?? []) {
        open();
      }
      opens.delete(sessionId);
    },
  };
}

const hello = {
  type: 'user',
  uuid: 'u1',
  message: { role: 'user', content: 'hello' },
  parent_tool_use_id: null,
};

test('concurrent loads of one session share one read and a later load reads again', async () => {
  const { history, agent, messageCalls } = setup({ messages: { x: [hello] } });
  const gated = gateMessages(agent);
  const first = history.loadHistoryEvents(claudeTranscript('x', PROJECT_A));
  const second = history.loadHistoryEvents(claudeTranscript('x', PROJECT_A));
  const otherDir = history.loadHistoryEvents(claudeTranscript('x', PROJECT_B));
  await waitFor(() => gated.started.length === 2, 'both reads to start');
  await settle();
  assert.deepEqual(gated.started, ['x', 'x']);
  gated.release('x');
  const [one, two, three] = await Promise.all([first, second, otherDir]);
  assert.equal(one, two);
  assert.equal(one.events.length, 1);
  assert.equal(three.events.length, 1);
  assert.deepEqual(
    messageCalls.map(({ options }) => options.dir),
    [PROJECT_A, PROJECT_B],
  );

  const again = history.loadHistoryEvents(claudeTranscript('x', PROJECT_A));
  await waitFor(() => gated.started.length === 3, 'the later read to start');
  gated.release('x');
  assert.notEqual(await again, one);
});

test('at most MAX_CONCURRENT_HISTORY_LOADS reads run at once and the queue drains in order', async () => {
  const names = Array.from({ length: MAX_CONCURRENT_HISTORY_LOADS + 2 }, (_item, i) => `s${i}`);
  const { history, agent } = setup({
    messages: Object.fromEntries(names.map((name) => [name, [hello]])),
  });
  const gated = gateMessages(agent);
  const loads = names.map((name) => history.loadHistoryEvents(claudeTranscript(name, PROJECT_A)));
  const queued = names.slice(MAX_CONCURRENT_HISTORY_LOADS);

  await waitFor(() => gated.started.length === MAX_CONCURRENT_HISTORY_LOADS, 'the first reads');
  await settle();
  assert.deepEqual(gated.started, names.slice(0, MAX_CONCURRENT_HISTORY_LOADS));

  gated.release(names[0]);
  await waitFor(() => gated.started.length === MAX_CONCURRENT_HISTORY_LOADS + 1, 'a queued read');
  await settle();
  assert.deepEqual(gated.started, names.slice(0, MAX_CONCURRENT_HISTORY_LOADS + 1));

  const joined = history.loadHistoryEvents(claudeTranscript(queued[1], PROJECT_A));
  assert.equal(joined, loads[names.indexOf(queued[1])]);

  for (const name of names) {
    await waitFor(() => gated.started.includes(name), `${name} to start`);
    gated.release(name);
  }
  const results = await Promise.all(loads);
  assert.deepEqual(
    results.map((result) => result.events.length),
    names.map(() => 1),
  );
});

test('a failed read frees its slot and is not remembered', async () => {
  const { history, agent, messageCalls } = setup({ messages: { fine: [hello] } });
  let broken = true;
  const original = agent.getSessionMessages;
  agent.getSessionMessages = /** @type {any} */ (
    async (/** @type {string} */ sessionId, /** @type {{dir?: string}} */ options) => {
      if (sessionId.startsWith('bad') && broken) {
        throw new Error('EIO');
      }
      return original(sessionId, options);
    }
  );
  const failures = Array.from({ length: MAX_CONCURRENT_HISTORY_LOADS + 1 }, (_item, i) =>
    assert.rejects(history.loadHistoryEvents(claudeTranscript(`bad${i}`, PROJECT_A)), /EIO/),
  );
  await Promise.all(failures);
  assert.equal(
    (await history.loadHistoryEvents(claudeTranscript('fine', PROJECT_A))).events.length,
    1,
  );

  broken = false;
  await history.loadHistoryEvents(claudeTranscript('bad0', PROJECT_A));
  assert.equal(messageCalls.filter(({ sessionId }) => sessionId === 'bad0').length, 1);
});

test('a project scan that ends after invalidateProjects does not fill the cache', async () => {
  const fake = setup({ past: [info(1)] });
  const list = fake.agent.listSessions;
  /** @type {(() => void) | undefined} */
  let release;
  let blocked = true;
  fake.agent.listSessions = async (options) => {
    const rows = await list(options);
    if (blocked) {
      blocked = false;
      await new Promise((resolve) => {
        release = () => resolve(undefined);
      });
    }
    return rows;
  };
  const scanning = fake.history.recentProjects(new Set());
  await waitFor(() => release !== undefined, 'the scan to start');
  fake.history.invalidateProjects();
  release?.();
  assert.deepEqual(await scanning, [PROJECT_A]);
  await fake.history.recentProjects(new Set());
  assert.equal(fake.listCalls.length, 2);
});

test('concurrent image requests for one session share a single transcript read', async () => {
  const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
  const message = {
    type: 'user',
    uuid: 'u1',
    message: {
      role: 'user',
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }],
    },
  };
  const fake = setup({ past: [info(1)], messages: { 'id-1': [message] } });
  const results = await Promise.all([
    fake.history.loadImage(claudeTranscript('id-1', PROJECT_A), 'u1', 0),
    fake.history.loadImage(claudeTranscript('id-1', PROJECT_A), 'u1', 0),
    fake.history.loadImage(claudeTranscript('id-1', PROJECT_A), 'u1', 0),
  ]);
  assert.equal(
    results.every((result) => result?.mediaType === 'image/png'),
    true,
  );
  assert.equal(fake.messageCalls.length, 1);
  await fake.history.loadImage(claudeTranscript('id-1', PROJECT_A), 'u1', 0);
  assert.equal(fake.messageCalls.length, 2);
});

test('the sessions of every harness are listed as one, and each acts through its own', async (t) => {
  const rootDir = await makeTmpDir(t);
  const project = join(rootDir, 'p');
  await mkdir(project);
  await mkdir(join(rootDir, 'state'));
  const piId = 'f0000000-0000-4000-8000-000000000000';
  const { history } = setupManager({
    rootDir,
    now: () => NOW,
    agentOptions: { past: [info(1, { cwd: project }), info(3, { cwd: project })] },
  });
  await writePiSession(piSessionsDir(rootDir), {
    id: piId,
    cwd: project,
    timestamp: new Date(NOW - 2_000_000).toISOString(),
    entries: [
      {
        id: 'abcd0001',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'from pi' },
            { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
          ],
        },
      },
    ],
  });
  const first = await history.listPast({ offset: 0, limit: 2, exclude: new Set() });
  const second = await history.listPast({
    offset: first.nextOffset,
    limit: 2,
    exclude: new Set(),
  });
  assert.deepEqual(
    [...first.sessions, ...second.sessions].map((session) => [session.id, session.harness]),
    [
      ['id-1', 'claude'],
      [piId, 'pi'],
      ['id-3', 'claude'],
    ],
  );
  assert.equal(second.hasMore, false);

  const past = /** @type {import('../../src/protocol.js').PastSession} */ (
    await history.getPast(piId)
  );
  assert.deepEqual([past.harness, past.cwd, past.title], ['pi', project, 'from pi']);
  const image = await history.loadImage(past, entryUuid('abcd0001'), 0);
  assert.deepEqual(
    [image?.mediaType, image?.bytes.toString('base64')],
    ['image/png', 'iVBORw0KGgo='],
  );
  await assert.rejects(
    history.fork({ harness: 'pi', id: piId, cwd: project }, 'u1'),
    isDomainError('bad_request'),
  );
  await history.archive(past, true);
  assert.equal((await history.getPast(piId))?.archived, true);
  await history.remove(past);
  assert.equal(await history.getPast(piId), undefined);
});
