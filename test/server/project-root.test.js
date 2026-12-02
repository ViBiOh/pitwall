import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProjectRoot, isInside } from '../../src/server/project-root.js';
import { makeTmpDir } from '../helpers/tmp.js';

test('isInside is exact about path segments', () => {
  const cases = {
    'the directory itself': ['/a/b', '/a/b', true],
    'a child': ['/a/b', '/a/b/c', true],
    'a deep child': ['/a/b', '/a/b/c/d', true],
    'a trailing slash': ['/a/b', '/a/b/', true],
    'a sibling with the same prefix': ['/a/b', '/a/bc', false],
    'the parent': ['/a/b', '/a', false],
    'a sibling': ['/a/b', '/a/c', false],
    'dot dot out': ['/a/b', '/a/b/../c', false],
    'dot dot back in': ['/a/b', '/a/b/../b/c', true],
    'a child starting with two dots': ['/a/b', '/a/b/..c', true],
    'the filesystem root contains everything': ['/', '/x/y', true],
  };
  for (const [name, [dir, path, expected]] of Object.entries(cases)) {
    assert.equal(isInside(String(dir), String(path)), expected, name);
  }
});

test('resolve returns the real path of a directory inside the root', async (t) => {
  const base = await makeTmpDir(t);
  const outside = await makeTmpDir(t);
  const root = createProjectRoot(base);
  await mkdir(join(base, 'real'));
  await writeFile(join(base, 'file'), '');
  await symlink(join(base, 'real'), join(base, 'link'));
  await symlink(outside, join(base, 'escape'));
  await symlink(join(base, 'missing'), join(base, 'dangling'));
  const cases = {
    'the root itself': [base, base],
    'a child': [join(base, 'real'), join(base, 'real')],
    'a symlink inside': [join(base, 'link'), join(base, 'real')],
    'dot segments': [join(base, 'real', '..', 'real'), join(base, 'real')],
    'a symlink out of the root': [join(base, 'escape'), null],
    outside: [outside, null],
    'the parent of the root': [join(base, '..'), null],
    'a prefix sibling': [`${base}-sibling`, null],
    'a file': [join(base, 'file'), null],
    missing: [join(base, 'missing'), null],
    'a dangling symlink': [join(base, 'dangling'), null],
  };
  for (const [name, [path, expected]] of Object.entries(cases)) {
    assert.equal(await root.resolve(String(path)), expected, name);
  }
});

test('a resolver checks each path once', async (t) => {
  const base = await makeTmpDir(t);
  const root = createProjectRoot(base);
  const resolve = root.resolver();
  assert.equal(resolve(base), resolve(base));
  assert.equal(await resolve(base), base);
  assert.notEqual(root.resolver()(base), resolve(base));
});
