import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isInside } from '../../src/server/paths.js';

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
