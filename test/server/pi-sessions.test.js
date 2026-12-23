import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { PI_RENAME_TIMEOUT_MS, PI_SESSION_MAX_BYTES } from '../../src/server/constants.js';
import { statePaths } from '../../src/server/state-paths.js';
import { entryUuid } from '../../src/server/pi-normalize.js';
import { createPiSessions } from '../../src/server/pi-sessions.js';
import { isDomainError } from '../helpers/errors.js';
import { createFakePi, piSessionsDir, writePiSession } from '../helpers/fake-pi.js';
import { createRecordingLogger } from '../helpers/log.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { waitFor } from '../helpers/wait.js';

const ID_A = 'a1000000-0000-4000-8000-000000000000';
const ID_B = 'b2000000-0000-4000-8000-000000000000';

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string | undefined>} [env]
 */
async function setup(t, env = {}) {
  const home = await makeTmpDir(t);
  const project = join(home, 'project');
  const stateDir = join(home, 'state');
  await mkdir(project);
  await mkdir(stateDir);
  const fakePi = createFakePi();
  const { log, warnings } = createRecordingLogger();
  /** @param {Record<string, string | undefined>} [givenEnv] */
  const create = (givenEnv = env) =>
    createPiSessions({
      env: givenEnv,
      home,
      stateDir,
      piPath: '/opt/pi/bin/pi',
      spawnPi: fakePi.spawnPi,
      log,
      sentAt: new Map(),
    });
  return { home, project, stateDir, fakePi, warnings, create, sessions: create() };
}

/**
 * @param {string} role
 * @param {string} text
 * @param {string} [timestamp]
 */
const message = (role, text, timestamp) => ({
  message:
    role === 'user'
      ? { role, content: text }
      : { role, content: [{ type: 'text', text }], stopReason: 'stop' },
  ...(timestamp && { timestamp }),
});

test('pi sessions are listed newest first, named by their last name, else their first prompt', async (t) => {
  const { home, project, sessions } = await setup(t);
  const dir = piSessionsDir(home);
  await writePiSession(dir, {
    id: ID_A,
    cwd: project,
    timestamp: '2026-01-01T00:00:00.000Z',
    entries: [
      message('user', 'fix the tests', '2026-01-01T00:00:01.000Z'),
      message('assistant', 'Fixed', '2026-01-01T00:00:02.000Z'),
      { type: 'session_info', name: 'First name' },
      { type: 'session_info', name: 'Tests' },
    ],
  });
  await writePiSession(dir, {
    id: ID_B,
    cwd: join(home, 'other'),
    timestamp: '2026-01-03T00:00:00.000Z',
    entries: [
      message('user', 'write the docs', '2026-01-03T00:00:01.000Z'),
      message('assistant', 'Done', '2026-01-03T00:00:05.000Z'),
    ],
  });
  assert.deepEqual(await sessions.list({ limit: 10 }), [
    {
      sessionId: ID_B,
      harness: 'pi',
      cwd: join(home, 'other'),
      title: 'write the docs',
      lastModified: Date.parse('2026-01-03T00:00:05.000Z'),
      createdAt: Date.parse('2026-01-03T00:00:00.000Z'),
      gitBranch: null,
      archived: false,
    },
    {
      sessionId: ID_A,
      harness: 'pi',
      cwd: project,
      title: 'Tests',
      lastModified: Date.parse('2026-01-01T00:00:02.000Z'),
      createdAt: Date.parse('2026-01-01T00:00:00.000Z'),
      gitBranch: null,
      archived: false,
    },
  ]);
  assert.deepEqual(
    (await sessions.list({ limit: 1 })).map((row) => row.sessionId),
    [ID_B],
  );
  assert.deepEqual(
    (await sessions.list({ dir: project, limit: 10 })).map((row) => row.sessionId),
    [ID_A],
  );
  assert.equal((await sessions.info(ID_A))?.title, 'Tests');
  assert.equal((await sessions.info(ID_A, project))?.title, 'Tests');
  assert.equal(await sessions.info(ID_A, join(home, 'other')), undefined);
});

test('files that are not session files of pi are left out', async (t) => {
  const { home, project, sessions } = await setup(t);
  const dir = piSessionsDir(home);
  const real = await writePiSession(dir, { id: ID_A, cwd: project, entries: [] });
  const folder = dirname(real);
  /** @type {Record<string, string>} */
  const files = {
    'notes.txt': 'not a session',
    '2026-01-01T00-00-00-000Z_not-a-uuid.jsonl': '{"type":"session"}\n',
    [`2026-01-01T00-00-00-000Z_${ID_B}.jsonl`]: `{"type":"session","id":"${ID_A}","cwd":"${project}"}\n`,
    [`2026-01-02T00-00-00-000Z_${'c3000000-0000-4000-8000-000000000000'}.jsonl`]: `{"type":"message","id":"x"}\n`,
    [`2026-01-03T00-00-00-000Z_${'d4000000-0000-4000-8000-000000000000'}.jsonl`]: 'not json\n',
  };
  for (const [name, body] of Object.entries(files)) {
    await writeFile(join(folder, name), body);
  }
  await symlink(
    real,
    join(folder, `2026-01-04T00-00-00-000Z_${'e5000000-0000-4000-8000-000000000000'}.jsonl`),
  );
  await symlink(folder, join(dir, '--linked--'));
  await writeFile(join(dir, `2026-01-01T00-00-00-000Z_${ID_B}.jsonl`), 'outside a project folder');
  assert.deepEqual(
    (await sessions.list({ limit: 10 })).map((row) => row.sessionId),
    [ID_A],
  );
});

test('the sessions directory is found as pi finds it', async (t) => {
  /** @type {Record<string, {env: (home: string) => Record<string, string>, settings?: object, dir: (home: string) => string}>} */
  const cases = {
    'the default': { env: () => ({}), dir: (home) => join(home, '.pi', 'agent', 'sessions') },
    'the session dir variable': {
      env: (home) => ({ PI_CODING_AGENT_SESSION_DIR: join(home, 'from-env') }),
      settings: { sessionDir: '~/from-settings' },
      dir: (home) => join(home, 'from-env'),
    },
    'the setting, under the home': {
      env: () => ({}),
      settings: { sessionDir: '~/from-settings' },
      dir: (home) => join(home, 'from-settings'),
    },
    'a relative setting, which pi reads from elsewhere': {
      env: () => ({}),
      settings: { sessionDir: 'relative' },
      dir: (home) => join(home, '.pi', 'agent', 'sessions'),
    },
    'the agent dir variable': {
      env: (home) => ({ PI_CODING_AGENT_DIR: join(home, 'agent') }),
      dir: (home) => join(home, 'agent', 'sessions'),
    },
  };
  for (const [name, { env, settings, dir }] of Object.entries(cases)) {
    const { home, project, create } = await setup(t);
    if (settings) {
      const agentDir = env(home).PI_CODING_AGENT_DIR ?? join(home, '.pi', 'agent');
      await mkdir(agentDir, { recursive: true });
      await writeFile(join(agentDir, 'settings.json'), JSON.stringify(settings));
    }
    await writePiSession(dir(home), { id: ID_A, cwd: project });
    assert.equal((await create(env(home)).list({ limit: 10 })).length, 1, name);
  }
});

test('a listed session is read again only once its file changed', async (t) => {
  const { home, project, sessions } = await setup(t);
  const path = await writePiSession(piSessionsDir(home), {
    id: ID_A,
    cwd: project,
    entries: [{ type: 'session_info', name: 'aaaa' }],
  });
  assert.equal((await sessions.info(ID_A))?.title, 'aaaa');
  const text = await readFile(path, 'utf8');
  const time = new Date('2026-01-01T00:00:00.000Z');
  await writeFile(path, text.replace('"aaaa"', '"bbbb"'));
  await utimes(path, time, time);
  assert.equal((await sessions.info(ID_A))?.title, 'bbbb');
  await writeFile(path, text.replace('"aaaa"', '"cccc"'));
  await utimes(path, time, time);
  assert.equal((await sessions.info(ID_A))?.title, 'bbbb');
});

test('a transcript is the branch pi carries on, with its displayed custom messages', async (t) => {
  const { home, project, sessions } = await setup(t);
  await writePiSession(piSessionsDir(home), {
    id: ID_A,
    cwd: project,
    entries: [
      { id: 'root0001', parentId: null, ...message('user', 'first') },
      { id: 'answ0001', parentId: 'root0001', ...message('assistant', 'abandoned') },
      { id: 'answ0002', parentId: 'root0001', ...message('assistant', 'kept') },
      {
        id: 'cust0001',
        parentId: 'answ0002',
        type: 'custom_message',
        content: 'done',
        display: true,
      },
      { id: 'labl0001', parentId: 'cust0001', type: 'label', label: 'x' },
    ],
  });
  const messages = await sessions.read(ID_A, project);
  assert.deepEqual(messages, [
    { entryId: 'root0001', message: { role: 'user', content: 'first' } },
    {
      entryId: 'answ0002',
      message: { role: 'assistant', content: [{ type: 'text', text: 'kept' }], stopReason: 'stop' },
    },
    { entryId: 'cust0001', message: { role: 'custom', content: 'done', display: true } },
  ]);
  assert.deepEqual(
    sessions
      .outputs(messages)
      .flatMap((output) =>
        output.kind === 'event' ? [/** @type {{text?: string}} */ (output.event).text] : [],
      ),
    ['first', 'kept', 'done'],
  );
  await assert.rejects(sessions.read(ID_B, project), isDomainError('not_found'));
});

test('an image of a message is found again by the uuid its user event carries', async (t) => {
  const { home, project, sessions } = await setup(t);
  const png = { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' };
  const gif = { type: 'image', data: 'R0lGODlh', mimeType: 'image/gif' };
  await writePiSession(piSessionsDir(home), {
    id: ID_A,
    cwd: project,
    entries: [
      {
        id: 'abcd0001',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'look' },
            { type: 'image', data: 'AAAA', mimeType: 'image/bmp' },
            png,
            gif,
          ],
        },
      },
      { id: 'abcd0002', parentId: 'abcd0001', ...message('assistant', 'seen') },
    ],
  });
  const entries = await sessions.read(ID_A, project);
  const [user] = sessions.outputs(entries);
  const uuid = /** @type {any} */ (user).event.uuid;
  assert.equal(uuid, entryUuid('abcd0001'));
  /** @type {Record<string, [string, number, unknown]>} */
  const cases = {
    'the first image the page lists': [uuid, 0, { mediaType: 'image/png', data: png.data }],
    'the second one': [uuid, 1, { mediaType: 'image/gif', data: gif.data }],
    'an index past the images': [uuid, 2, undefined],
    'an assistant message': [entryUuid('abcd0002'), 0, undefined],
    'an unknown uuid': ['00000000-0000-4000-8000-000000000000', 0, undefined],
  };
  for (const [name, [wanted, index, want]] of Object.entries(cases)) {
    assert.deepEqual(sessions.image(entries, wanted, index), want, name);
  }
});

test('pitwall keeps the archived pi sessions, and forgets the ones that are gone', async (t) => {
  const { home, project, stateDir, create, sessions } = await setup(t);
  const dir = piSessionsDir(home);
  await writePiSession(dir, { id: ID_A, cwd: project });
  const pathB = await writePiSession(dir, { id: ID_B, cwd: project });
  await Promise.all([sessions.archive(ID_A, project, true), sessions.archive(ID_B, project, true)]);
  assert.deepEqual(
    (await create().list({ limit: 10 })).map((row) => [row.sessionId, row.archived]),
    [
      [ID_A, true],
      [ID_B, true],
    ],
  );
  await sessions.remove(ID_B, project);
  await assert.rejects(readFile(pathB), /ENOENT/);
  await sessions.archive(ID_A, project, false);
  assert.deepEqual(JSON.parse(await readFile(statePaths(stateDir).piArchived, 'utf8')), []);
  await assert.rejects(sessions.archive(ID_B, project, true), isDomainError('not_found'));
  await assert.rejects(
    sessions.archive(ID_A, join(home, 'other'), true),
    isDomainError('not_found'),
  );
});

test('a broken archive file counts as no archived session', async (t) => {
  const { home, project, stateDir, sessions, warnings } = await setup(t);
  const archivedFile = statePaths(stateDir).piArchived;
  await writePiSession(piSessionsDir(home), { id: ID_A, cwd: project });
  await writeFile(archivedFile, '{broken');
  assert.equal((await sessions.info(ID_A))?.archived, false);
  assert.deepEqual(warnings, [`ignoring ${archivedFile}: not a list of session ids`]);
});

test('delete removes only the session file found in the sessions directory', async (t) => {
  const { home, project, sessions } = await setup(t);
  const dir = piSessionsDir(home);
  const removed = await writePiSession(dir, { id: ID_A, cwd: project });
  const kept = await writePiSession(join(home, 'outside'), { id: ID_B, cwd: project });
  await symlink(dirname(kept), join(dir, '--elsewhere--'));
  await assert.rejects(sessions.remove(ID_B, project), isDomainError('not_found'));
  assert.ok(await readFile(kept, 'utf8'));
  await sessions.remove(ID_A, project);
  assert.deepEqual(await readdir(dirname(removed)), []);
  assert.deepEqual(await sessions.list({ limit: 10 }), []);
});

test('a closed session is renamed by a pi started for that one command', async (t) => {
  const { home, project, fakePi, sessions } = await setup(t);
  const path = await writePiSession(piSessionsDir(home), { id: ID_A, cwd: project });
  await sessions.rename(ID_A, 'New name', project);
  const [renamer] = fakePi.processes;
  assert.deepEqual(
    [renamer.command, renamer.args.at(-1), renamer.options.cwd],
    ['/opt/pi/bin/pi', path, project],
  );
  assert.deepEqual(
    renamer.commands.map(({ id: _id, ...command }) => command),
    [{ type: 'set_session_name', name: 'New name' }],
  );
  assert.equal(renamer.child.stdin.writableEnded, true);

  fakePi.answers.set_session_name = new Error('Session name cannot be empty');
  await assert.rejects(sessions.rename(ID_A, 'x', project), /Session name cannot be empty/);
  assert.equal(fakePi.processes[1].child.stdin.writableEnded, true);
  await assert.rejects(sessions.rename(ID_B, 'x', project), isDomainError('not_found'));
  assert.equal(fakePi.processes.length, 2);
});

test('a rename that pi does not answer in time fails and stops that pi', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { home, project, fakePi, sessions } = await setup(t);
  await writePiSession(piSessionsDir(home), { id: ID_A, cwd: project });
  fakePi.answers.set_session_name = 'hold';
  const renamed = sessions.rename(ID_A, 'New name', project);
  const outcome = assert.rejects(renamed, { message: 'pi did not rename the session in time' });
  await waitFor(() => fakePi.processes.length === 1, 'the renamer');
  await fakePi.processes[0].nextCommand('set_session_name');
  t.mock.timers.tick(PI_RENAME_TIMEOUT_MS);
  await outcome;
  assert.equal(fakePi.processes[0].child.stdin.writableEnded, true);
});

test('a session file over the size limit is left out, and pi sessions cannot be forked', async (t) => {
  const { home, project, sessions } = await setup(t);
  const path = await writePiSession(piSessionsDir(home), { id: ID_A, cwd: project });
  assert.equal((await sessions.info(ID_A))?.sessionId, ID_A);
  await truncate(path, PI_SESSION_MAX_BYTES + 1);
  assert.equal(await sessions.info(ID_A), undefined);
  assert.deepEqual(await sessions.list({ limit: 10 }), []);
  await assert.rejects(sessions.read(ID_A, project), isDomainError('not_found'));
  assert.equal(sessions.fork, null);
});
