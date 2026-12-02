import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { SMALL_FILE_MAX_BYTES } from '../../src/server/constants.js';
import { readSmallFile } from '../../src/server/small-file.js';
import { makeTmpDir } from '../helpers/tmp.js';

test('a regular file within the limit is read, a missing one is quietly absent', async (t) => {
  const dir = await makeTmpDir(t);
  /** @type {string[]} */
  const warnings = [];
  const log = { warn: (/** @type {string} */ message) => warnings.push(message) };
  await writeFile(join(dir, 'ok'), 'hello');
  await writeFile(join(dir, 'limit'), 'x'.repeat(SMALL_FILE_MAX_BYTES));
  await symlink(join(dir, 'ok'), join(dir, 'link'));
  assert.equal(await readSmallFile(join(dir, 'ok'), log), 'hello');
  assert.equal((await readSmallFile(join(dir, 'limit'), log))?.length, SMALL_FILE_MAX_BYTES);
  assert.equal(await readSmallFile(join(dir, 'link'), log), 'hello');
  assert.equal(await readSmallFile(join(dir, 'missing'), log), null);
  assert.deepEqual(warnings, []);
});

test('anything else is ignored with a warning', async (t) => {
  const dir = await makeTmpDir(t);
  await mkdir(join(dir, 'directory'));
  await writeFile(join(dir, 'big'), 'x'.repeat(SMALL_FILE_MAX_BYTES + 1));
  await writeFile(join(dir, 'file'), 'x');
  const cases = {
    directory: join(dir, 'directory'),
    'too large': join(dir, 'big'),
    'file used as a directory': join(dir, 'file', 'child'),
  };
  for (const [name, path] of Object.entries(cases)) {
    /** @type {string[]} */
    const warnings = [];
    assert.equal(
      await readSmallFile(path, { warn: (message) => warnings.push(message) }),
      null,
      name,
    );
    assert.equal(warnings.length, 1, name);
    assert.ok(warnings[0].startsWith(`ignoring ${path}`), name);
  }
});
