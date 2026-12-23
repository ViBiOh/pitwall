import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join, relative } from 'node:path';
import { test } from 'node:test';
import { findExecutable } from '../../src/server/executable.js';
import { makeTmpDir } from '../helpers/tmp.js';

test('findExecutable takes the first executable of a PATH directory', async (t) => {
  const dir = await makeTmpDir(t);
  for (const [name, mode] of Object.entries({ plain: 0o644, first: 0o755, second: 0o755 })) {
    await mkdir(join(dir, name));
    await writeFile(join(dir, name, 'pi'), '#!/bin/sh\n', { mode });
  }
  const path = (/** @type {string[]} */ ...dirs) => dirs.join(delimiter);
  /** @type {Record<string, [string | undefined, string | null]>} */
  const cases = {
    'first executable wins': [
      path(join(dir, 'first'), join(dir, 'second')),
      join(dir, 'first', 'pi'),
    ],
    'file without the execute bit skipped': [
      path(join(dir, 'plain'), join(dir, 'second')),
      join(dir, 'second', 'pi'),
    ],
    'relative entry skipped': [
      path('', relative(process.cwd(), join(dir, 'first')), join(dir, 'second')),
      join(dir, 'second', 'pi'),
    ],
    'directory without it': [path(dir), null],
    'only a non executable': [path(join(dir, 'plain')), null],
    'no PATH': [undefined, null],
  };
  for (const [name, [pathValue, expected]] of Object.entries(cases)) {
    assert.equal(await findExecutable('pi', { PATH: pathValue }), expected, name);
  }
});
