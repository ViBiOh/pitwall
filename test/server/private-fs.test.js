import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { chmod, mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertOwned, ensurePrivateDir, isExposed } from '../../src/server/private-fs.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { createRecordingLogger } from '../helpers/log.js';

test('ensurePrivateDir sets 0700 on every directory it creates and leaves existing parents alone', async (t) => {
  const dir = await makeTmpDir(t);
  await chmod(dir, 0o755);
  const cases = {
    'instance directory under a missing instances directory': {
      path: ['a', 'instances', 'x'],
      created: [['a'], ['a', 'instances'], ['a', 'instances', 'x']],
    },
    'a single new directory': { path: ['solo'], created: [['solo']] },
  };
  for (const [name, { path, created }] of Object.entries(cases)) {
    await ensurePrivateDir(join(dir, ...path));
    for (const parts of created) {
      assert.equal((await stat(join(dir, ...parts))).mode & 0o777, 0o700, `${name}: ${parts}`);
    }
  }
  assert.equal((await stat(dir)).mode & 0o777, 0o755);
});

test('ensurePrivateDir leaves loose parents that already existed as they are', async (t) => {
  const dir = await makeTmpDir(t);
  const parent = join(dir, 'parent');
  await ensurePrivateDir(parent);
  await chmod(parent, 0o755);
  await ensurePrivateDir(join(parent, 'child'));
  assert.equal((await stat(parent)).mode & 0o777, 0o755);
  assert.equal((await stat(join(parent, 'child'))).mode & 0o777, 0o700);
});

test('ensurePrivateDir refuses a path that is a file', async (t) => {
  const dir = await makeTmpDir(t);
  const file = join(dir, 'file');
  await writeFile(file, 'x');
  await assert.rejects(ensurePrivateDir(file), { code: 'EEXIST' });
});

test('ensurePrivateDir creates a 0700 directory and tightens a loose one', async (t) => {
  const dir = await makeTmpDir(t);
  const state = join(dir, 'state');
  await ensurePrivateDir(state);
  assert.equal((await stat(state)).mode & 0o777, 0o700);
  await chmod(state, 0o755);
  const { log, warnings } = createRecordingLogger();
  await ensurePrivateDir(state, log);
  assert.equal((await stat(state)).mode & 0o777, 0o700);
  assert.equal(warnings.length, 1);
});

test('assertOwned accepts what is owned by you and of the expected kind', async (t) => {
  const dir = await makeTmpDir(t);
  const file = join(dir, 'file');
  await writeFile(file, 'x');
  assertOwned(await stat(dir), dir, 'directory');
  assertOwned(await stat(file), file, 'file');
});

test('assertOwned names the expected kind when the path is something else', async (t) => {
  const dir = await makeTmpDir(t);
  const file = join(dir, 'file');
  await writeFile(file, 'x');
  assert.throws(
    () => assertOwned(statSync(dir), dir, 'file'),
    new RegExp(`${dir} must be a regular file owned by you`),
  );
  assert.throws(
    () => assertOwned(statSync(file), file, 'directory'),
    new RegExp(`${file} must be a directory owned by you`),
  );
});

test('isExposed is true when group or other can access', async (t) => {
  const dir = await makeTmpDir(t);
  const file = join(dir, 'file');
  await writeFile(file, 'x');
  const cases = { 0o600: false, 0o700: false, 0o640: true, 0o604: true, 0o755: true };
  for (const [mode, exposed] of Object.entries(cases)) {
    await chmod(file, Number(mode));
    assert.equal(isExposed(await stat(file)), exposed, Number(mode).toString(8));
  }
});

test('ensurePrivateDir refuses a symlink to a directory', async (t) => {
  const dir = await makeTmpDir(t);
  await mkdir(join(dir, 'real'), { mode: 0o700 });
  await symlink(join(dir, 'real'), join(dir, 'link'));
  await assert.rejects(ensurePrivateDir(join(dir, 'link')), /must be a directory owned by you/);
});
