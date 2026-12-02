import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { writePrivateFileAtomic } from '../../src/server/atomic-file.js';
import { makeTmpDir } from '../helpers/tmp.js';

test('writePrivateFileAtomic replaces the file with a private one and keeps nothing else', async (t) => {
  const dir = await makeTmpDir(t);
  const file = join(dir, 'secret');
  await writeFile(file, 'old', { mode: 0o644 });
  await writePrivateFileAtomic(file, 'new\n');
  assert.equal(await readFile(file, 'utf8'), 'new\n');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dir), ['secret']);
});

test('writePrivateFileAtomic removes its temporary file when the replacement fails', async (t) => {
  const dir = await makeTmpDir(t);
  await mkdir(join(dir, 'target'));
  await assert.rejects(writePrivateFileAtomic(join(dir, 'target'), 'x'), { code: /^E/ });
  assert.deepEqual(await readdir(dir), ['target']);
});
