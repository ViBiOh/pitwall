import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClaudeHistory } from '../../src/server/claude-history.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { createRecordingLogger } from '../helpers/log.js';
import { makeTmpDir } from '../helpers/tmp.js';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const DIR = '/work/project';

/** @param {string} sessionId @param {Record<string, unknown>} [fields] */
const info = (sessionId, fields = {}) => ({
  sessionId,
  cwd: DIR,
  summary: 'a summary',
  lastModified: 1_000,
  ...fields,
});

/**
 * @param {import('node:test').TestContext} t
 * @param {Parameters<typeof createFakeAgent>[0]} [options]
 */
async function setup(t, options) {
  const fake = createFakeAgent(options);
  const projectsDir = await makeTmpDir(t);
  const { log, warnings } = createRecordingLogger();
  const history = createClaudeHistory({ agent: fake.agent, projectsDir, log });
  return { ...fake, history, projectsDir, warnings };
}

test('a row takes the best title the SDK has, and an empty one when there is none', async (t) => {
  const { history } = await setup(t, {
    past: [
      info(ID_A, { customTitle: 'named', firstPrompt: 'first' }),
      info(ID_B, { summary: undefined, firstPrompt: 'first', cwd: '', archived: true }),
      info('33333333-3333-4333-8333-333333333333', { summary: undefined }),
    ],
  });
  const rows = await history.list({ limit: 10 });
  assert.deepEqual(
    rows.map(({ title, cwd, archived, harness }) => [title, cwd, archived, harness]),
    [
      ['named', DIR, false, 'claude'],
      ['first', null, true, 'claude'],
      ['', DIR, false, 'claude'],
    ],
  );
});

test('a list is scoped to its directory, with no worktrees, and info reads the given directory', async (t) => {
  const { history, listCalls, infoCalls } = await setup(t, { past: [info(ID_A)] });
  await history.list({ limit: 5 });
  await history.list({ dir: DIR, limit: 5 });
  assert.deepEqual(listCalls, [
    { limit: 5, offset: 0 },
    { dir: DIR, includeWorktrees: false, limit: 5, offset: 0 },
  ]);
  assert.equal((await history.info(ID_A))?.sessionId, ID_A);
  assert.equal((await history.info(ID_A, DIR))?.sessionId, ID_A);
  assert.equal(await history.info(ID_B), undefined);
  assert.deepEqual(
    infoCalls.map((call) => call.options),
    [{}, { dir: DIR }, {}],
  );
});

test('a transcript is read as messages, mapped to events and searched for images', async (t) => {
  const image = {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
  };
  const messages = [
    { type: 'system', uuid: 's1', message: {} },
    {
      type: 'user',
      uuid: 'u1',
      session_id: ID_A,
      parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'text', text: 'look' }, image] },
    },
  ];
  const { history, messageCalls } = await setup(t, {
    past: [info(ID_A)],
    messages: { [ID_A]: messages },
  });
  const read = await history.read(ID_A, DIR);
  assert.deepEqual(messageCalls, [{ sessionId: ID_A, options: { dir: DIR } }]);
  const events = history.outputs(read).map((output) => output.kind === 'event' && output.event);
  assert.deepEqual(
    events.map((event) => event && event.type),
    ['user'],
  );
  assert.deepEqual(history.image(read, 'u1', 0), { mediaType: 'image/png', data: 'AAAA' });
  assert.equal(history.image(read, 'u1', 1), undefined);
  assert.equal(history.image(read, 'missing', 0), undefined);
});

test('archive, unarchive, rename and fork go through the SDK', async (t) => {
  const { history, mutations } = await setup(t, { past: [info(ID_A)] });
  await history.archive(ID_A, DIR, true);
  await history.archive(ID_A, DIR, false);
  await history.rename(ID_A, 'new title', DIR);
  const forkedId = await history.fork?.(ID_A, DIR, 'u1');
  assert.match(String(forkedId), /^[0-9a-f-]{36}$/);
  assert.deepEqual(
    mutations.map(({ action, sessionId, options }) => [action, sessionId, options.dir]),
    [
      ['archive', ID_A, DIR],
      ['unarchive', ID_A, DIR],
      ['rename', ID_A, DIR],
      ['fork', ID_A, DIR],
    ],
  );
});

test('a delete that failed halfway removes the leftovers, and a delete that failed whole fails', async (t) => {
  const failDelete = new Set([ID_A]);
  const refuseDelete = new Set([ID_B]);
  const { history, warnings, projectsDir } = await setup(t, {
    past: [info(ID_A), info(ID_B)],
    failDelete,
    refuseDelete,
  });
  await mkdir(join(projectsDir, 'project', ID_A, 'subagents'), { recursive: true });
  await writeFile(join(projectsDir, 'project', ID_A, 'subagents', 'agent.jsonl'), '{}');

  await history.remove(ID_A, DIR);
  assert.deepEqual(await readdir(join(projectsDir, 'project')), []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /deleted session 1111.* removed 1 leftover directory/);

  await assert.rejects(history.remove(ID_B, DIR), /EACCES/);
  assert.equal(warnings.length, 1);
});
