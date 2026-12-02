import assert from 'node:assert/strict';
import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { removeLeftovers } from '../../src/server/leftovers.js';
import { makeTmpDir } from '../helpers/tmp.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

test('removeLeftovers removes only a subagent directory whose transcript is gone', async (t) => {
  const base = await makeTmpDir(t);
  const projects = join(base, 'projects');
  const outside = join(base, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'keep.txt'), 'x');
  await Promise.all(
    ['alone', 'with-transcript', 'other-session'].map((name) =>
      mkdir(join(projects, name), { recursive: true }),
    ),
  );
  await mkdir(join(projects, 'alone', SESSION_ID, 'subagents'), { recursive: true });
  await writeFile(join(projects, 'alone', SESSION_ID, 'subagents', 'agent.jsonl'), '{}');
  await mkdir(join(projects, 'with-transcript', SESSION_ID));
  await writeFile(join(projects, 'with-transcript', `${SESSION_ID}.jsonl`), '{}');
  await mkdir(join(projects, 'other-session', OTHER_ID));
  await symlink(outside, join(projects, 'linked-project'));
  await symlink(outside, join(projects, 'other-session', SESSION_ID));

  assert.deepEqual(await removeLeftovers(projects, SESSION_ID), [
    join(projects, 'alone', SESSION_ID),
  ]);

  assert.deepEqual(await readdir(join(projects, 'alone')), []);
  assert.deepEqual(await readdir(join(projects, 'with-transcript')), [
    SESSION_ID,
    `${SESSION_ID}.jsonl`,
  ]);
  assert.deepEqual(await readdir(join(projects, 'other-session')), [SESSION_ID, OTHER_ID]);
  assert.deepEqual(await readdir(outside), ['keep.txt']);
});

test('removeLeftovers does nothing for a missing projects directory or an id that is not a UUID', async (t) => {
  const base = await makeTmpDir(t);
  await mkdir(join(base, 'projects', 'p', '..x'), { recursive: true });
  assert.deepEqual(await removeLeftovers(join(base, 'missing'), SESSION_ID), []);
  for (const badId of ['..', '../outside', 'x/y', '', `${SESSION_ID}/..`]) {
    assert.deepEqual(await removeLeftovers(join(base, 'projects'), badId), [], badId);
  }
  assert.deepEqual(await readdir(join(base, 'projects', 'p')), ['..x']);
});
