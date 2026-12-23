import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocksOf, plainText } from '../../src/server/pi-content.js';
import { recordsOf, textOf } from '../../src/server/record.js';

const BLOCKS = [
  { type: 'text', text: 'one' },
  { type: 'image', data: 'AAAA' },
  'not a block',
  { type: 'text', text: 'two' },
  { type: 'text', text: 3 },
];

test('blocksOf lists the records of a content, a text standing for one text block', () => {
  const cases = {
    text: ['hi', [{ type: 'text', text: 'hi' }]],
    list: [BLOCKS, [BLOCKS[0], BLOCKS[1], BLOCKS[3], BLOCKS[4]]],
    'another value': [42, []],
    missing: [undefined, []],
  };
  for (const [name, [content, expected]] of Object.entries(cases)) {
    assert.deepEqual(blocksOf(content), expected, name);
  }
});

test('plainText joins the text blocks with the separator', () => {
  /** @type {Record<string, [unknown, string, string]>} */
  const cases = {
    'a text': ['hi', '\n\n', 'hi'],
    'blocks with a blank line': [BLOCKS, '\n\n', 'one\n\ntwo\n\n'],
    'blocks with a space': [BLOCKS, ' ', 'one two '],
    'no text block': [[{ type: 'image' }], ' ', ''],
    'another value': [null, ' ', ''],
  };
  for (const [name, [content, separator, expected]] of Object.entries(cases)) {
    assert.equal(plainText(content, separator), expected, name);
  }
});

test('recordsOf and textOf keep only what has the right shape', () => {
  assert.deepEqual(recordsOf([{ a: 1 }, 'x', null, [], { b: 2 }]), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(recordsOf({ a: 1 }), []);
  assert.deepEqual([textOf('hi'), textOf(1), textOf(undefined)], ['hi', '', '']);
});
