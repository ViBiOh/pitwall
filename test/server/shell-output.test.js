import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanOutput, createOutputCollector } from '../../src/server/shell-output.js';

const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);

test('cleanOutput drops escape sequences and control characters but newlines and tabs', () => {
  const cases = {
    colors: { input: `${ESC}[31mred${ESC}[0m text`, expected: 'red text' },
    'a window title': { input: `${ESC}]0;title${BEL}after`, expected: 'after' },
    'a title ended by ST': { input: `${ESC}]0;title${ESC}\\after`, expected: 'after' },
    'a charset switch': { input: `${ESC}(Bplain`, expected: 'plain' },
    'CRLF line ends': { input: 'a\r\nb\r\n', expected: 'a\nb\n' },
    'a progress bar': { input: '10%\r50%\r100%\ndone', expected: '100%\ndone' },
    'a line ended by a carriage return': { input: 'done\r', expected: 'done' },
    'CR CR LF line ends': { input: 'a\r\r\nb', expected: 'a\nb' },
    'tabs and newlines stay': { input: 'a\tb\nc', expected: 'a\tb\nc' },
    'bell and backspace go': { input: `a${BEL}b\bc`, expected: 'abc' },
    'bidi overrides go': { input: 'safe\u202Eevil', expected: 'safeevil' },
    'unicode stays': { input: 'héllo wörld ✓', expected: 'héllo wörld ✓' },
  };
  for (const [name, { input, expected }] of Object.entries(cases)) {
    assert.equal(cleanOutput(input), expected, name);
  }
});

test('the collector keeps what fits whole and cuts the middle of the rest', () => {
  /** @type {Record<string, {chunks: string[], max: number, text: string, truncated: boolean}>} */
  const cases = {
    'output under the limit': { chunks: ['ab', 'cd'], max: 10, text: 'abcd', truncated: false },
    'a cut at line ends': {
      chunks: ['one\ntwo\n', 'three\nfour\n'],
      max: 12,
      text: 'one\n… [11 bytes omitted]\nfour\n',
      truncated: true,
    },
    'binary output': {
      chunks: ['a\0b'],
      max: 10,
      text: '[binary output, 3 bytes]',
      truncated: false,
    },
  };
  for (const [name, { chunks, max, text, truncated }] of Object.entries(cases)) {
    const collector = createOutputCollector(max);
    for (const chunk of chunks) {
      collector.add(Buffer.from(chunk));
    }
    assert.deepEqual(collector.finish(), { text, truncated }, name);
  }
});
