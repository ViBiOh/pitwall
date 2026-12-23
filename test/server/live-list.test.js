import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_SESSIONS } from '../../src/server/constants.js';
import { createLiveList } from '../../src/server/live-list.js';
import { statePaths } from '../../src/server/state-paths.js';
import { createRecordingLogger } from '../helpers/log.js';
import { makeTmpDir } from '../helpers/tmp.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CLAUDE = { harness: 'claude', cwd: null, title: null };

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const stateDir = await makeTmpDir(t);
  const { log, lines } = createRecordingLogger();
  const file = statePaths(stateDir).liveList;
  return { list: createLiveList({ stateDir, log }), lines, file, stateDir };
}

/** @param {string} file */
const readList = async (file) => JSON.parse(await readFile(file, 'utf8'));

test('a missing list restores nothing and says nothing', async (t) => {
  const { list, lines } = await setup(t);
  assert.deepEqual(await list.load(), []);
  assert.deepEqual(lines, []);
});

test('saves wait for the release, then write the latest list once, privately', async (t) => {
  const { list, file } = await setup(t);
  list.save([
    { id: SESSION_ID, ...CLAUDE, permissionMode: 'plan', model: null, effort: null, costUsd: null },
  ]);
  list.save([
    {
      id: SESSION_ID,
      ...CLAUDE,
      permissionMode: 'plan',
      model: 'opus',
      effort: 'high',
      costUsd: 1.5,
    },
  ]);
  await list.flush();
  await assert.rejects(stat(file), { code: 'ENOENT' });

  list.release();
  await list.flush();
  assert.deepEqual(await readList(file), [
    {
      id: SESSION_ID,
      ...CLAUDE,
      permissionMode: 'plan',
      model: 'opus',
      effort: 'high',
      costUsd: 1.5,
    },
  ]);
  assert.equal((await stat(file)).mode & 0o777, 0o600);

  list.save([]);
  await list.flush();
  assert.deepEqual(await readList(file), []);
});

test('a release with nothing saved empties the list', async (t) => {
  const { list, file } = await setup(t);
  await writeFile(
    file,
    JSON.stringify([
      { id: SESSION_ID, permissionMode: 'plan', model: null, effort: null, costUsd: null },
    ]),
  );
  list.release();
  await list.flush();
  assert.deepEqual(await readList(file), []);
});

test('an unusable list or entry is skipped with a warning', async (t) => {
  const good = {
    id: SESSION_ID,
    harness: 'pi',
    cwd: '/work',
    title: 'Fix the tests',
    permissionMode: 'acceptEdits',
    model: 'sonnet',
    effort: 'max',
    costUsd: 2,
  };
  const cases = {
    'not JSON': { content: '{', entries: [], warned: true },
    'not a list': { content: '{}', entries: [], warned: true },
    'bad entries': {
      content: JSON.stringify([
        good,
        { id: 'nope', permissionMode: 'plan', model: null },
        { id: OTHER, permissionMode: 'yolo', model: null },
        { id: OTHER, permissionMode: 'plan', model: '' },
        { id: OTHER, permissionMode: 'plan', model: 'two\nlines' },
        { id: OTHER, permissionMode: 'plan', model: null, costUsd: -1 },
        { id: OTHER, permissionMode: 'plan', model: null, effort: 'turbo' },
        { id: OTHER, permissionMode: 'plan', model: null, harness: 'Pi!' },
        { id: OTHER, permissionMode: 'plan', model: null, cwd: 5 },
        { id: OTHER, permissionMode: 'plan', model: null, title: ['x'] },
        null,
      ]),
      entries: [good],
      warned: true,
    },
    'a clean list': { content: JSON.stringify([good]), entries: [good], warned: false },
  };
  for (const [name, { content, entries, warned }] of Object.entries(cases)) {
    const { list, lines, file } = await setup(t);
    await writeFile(file, content);
    assert.deepEqual(await list.load(), entries, name);
    assert.equal(
      lines.some((line) => line.startsWith('warn')),
      warned,
      name,
    );
  }
});

test('an entry without a harness, cost or effort reads as Claude Code, nothing spent at the default effort', async (t) => {
  const { list, lines, file } = await setup(t);
  await writeFile(file, JSON.stringify([{ id: SESSION_ID, permissionMode: 'plan', model: null }]));
  assert.deepEqual(await list.load(), [
    { id: SESSION_ID, ...CLAUDE, permissionMode: 'plan', model: null, effort: null, costUsd: null },
  ]);
  assert.deepEqual(lines, []);
});

test(`at most ${MAX_SESSIONS} sessions come back`, async (t) => {
  const { list, file } = await setup(t);
  const many = Array.from({ length: MAX_SESSIONS + 2 }, (_slot, i) => ({
    id: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`,
    permissionMode: 'default',
    model: null,
    effort: null,
    costUsd: null,
  }));
  await writeFile(file, JSON.stringify(many));
  assert.equal((await list.load()).length, MAX_SESSIONS);
});

test('a list that cannot be written is a warning, and the same save tries again', async (t) => {
  const { stateDir } = await setup(t);
  const { log, lines } = createRecordingLogger();
  const list = createLiveList({ stateDir: join(stateDir, 'gone'), log });
  const entries = [
    {
      id: SESSION_ID,
      ...CLAUDE,
      permissionMode: /** @type {const} */ ('plan'),
      model: null,
      effort: null,
      costUsd: null,
    },
  ];
  list.release();
  list.save(entries);
  await list.flush();
  list.save(entries);
  await list.flush();
  assert.equal(lines.filter((line) => line.includes('live session list not saved')).length, 3);
});
