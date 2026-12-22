import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHORT_ID_CHARS } from '../../src/server/constants.js';
import { errorMessage, isErrno } from '../../src/server/errors.js';
import { clipText, isModelText, shortId } from '../../src/server/text.js';

test('clipText cuts by code points and keeps surrogate pairs whole', () => {
  assert.equal(clipText('abc', 3), 'abc');
  assert.equal(clipText('abcd', 3), 'ab…');
  const faces = '😀'.repeat(5);
  assert.equal(clipText(faces, 3), '😀😀…');
  assert.equal(clipText(faces, 5), faces);
});

test('a model text is a non-empty value that cleaning leaves as it is', () => {
  /** @type {Record<string, [unknown, boolean]>} */
  const cases = {
    alias: ['opus', true],
    id: ['claude-opus-4-5', true],
    empty: ['', false],
    'not a string': [null, false],
    'a line break': ['two\nlines', false],
    'surrounding space': [' opus', false],
    'too long': ['x'.repeat(121), false],
  };
  for (const [name, [value, expected]] of Object.entries(cases)) {
    assert.equal(isModelText(value), expected, name);
  }
});

test('shortId keeps the first characters of an id', () => {
  assert.equal(shortId('0123456789abcdef'), '0123456789abcdef'.slice(0, SHORT_ID_CHARS));
});

test('errorMessage reads an Error or names whatever else was thrown', () => {
  assert.equal(errorMessage(new Error('boom')), 'boom');
  assert.equal(errorMessage('plain'), 'plain');
  assert.equal(errorMessage(42), '42');
});

test('isErrno matches the code of a system error only', () => {
  const missing = Object.assign(new Error('gone'), { code: 'ENOENT' });
  assert.equal(isErrno(missing, 'ENOENT'), true);
  assert.equal(isErrno(missing, 'EACCES'), false);
  assert.equal(isErrno(new Error('plain'), 'ENOENT'), false);
  assert.equal(isErrno('ENOENT', 'ENOENT'), false);
});
