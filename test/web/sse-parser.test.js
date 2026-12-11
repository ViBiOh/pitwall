import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createSseParser } from '../../src/web/js/lib/sse-parser.js';

/**
 * @param {string[]} chunks
 * @returns {{event: string, data: string, id: string}[]}
 */
function parse(chunks) {
  /** @type {{event: string, data: string, id: string}[]} */
  const frames = [];
  const parser = createSseParser((frame) => frames.push(frame));
  for (const chunk of chunks) {
    parser.push(chunk);
  }
  parser.end();
  return frames;
}

/** @param {string} text */
const bytewise = (text) => [...text];

describe('createSseParser', () => {
  const cases = {
    'single frame': {
      chunks: ['event: hello\ndata: {"a":1}\n\n'],
      want: [{ event: 'hello', data: '{"a":1}', id: '' }],
    },
    'default event name is message': {
      chunks: ['data: x\n\n'],
      want: [{ event: 'message', data: 'x', id: '' }],
    },
    'multi line data joins with newline': {
      chunks: ['data: a\ndata: b\ndata:\ndata: d\n\n'],
      want: [{ event: 'message', data: 'a\nb\n\nd', id: '' }],
    },
    'comments are ignored': {
      chunks: [': ping\n\nevent: x\n: inline\ndata: 1\n\n'],
      want: [{ event: 'x', data: '1', id: '' }],
    },
    'frames without data are dropped': {
      chunks: ['event: lonely\n\nretry: 2000\n\n'],
      want: [],
    },
    'id persists across frames': {
      chunks: ['id: a-1\ndata: 1\n\ndata: 2\n\nid: a-2\ndata: 3\n\n'],
      want: [
        { event: 'message', data: '1', id: 'a-1' },
        { event: 'message', data: '2', id: 'a-1' },
        { event: 'message', data: '3', id: 'a-2' },
      ],
    },
    'id with NUL is ignored': {
      chunks: ['id: a\0b\ndata: 1\n\n'],
      want: [{ event: 'message', data: '1', id: '' }],
    },
    'CRLF line endings': {
      chunks: ['event: x\r\ndata: 1\r\n\r\n'],
      want: [{ event: 'x', data: '1', id: '' }],
    },
    'bare CR line endings': {
      chunks: ['event: x\rdata: 1\r\r'],
      want: [{ event: 'x', data: '1', id: '' }],
    },
    'CRLF split across chunks': {
      chunks: ['data: 1\r', '\n\r', '\n'],
      want: [{ event: 'message', data: '1', id: '' }],
    },
    'leading BOM is stripped': {
      chunks: ['﻿data: 1\n\n'],
      want: [{ event: 'message', data: '1', id: '' }],
    },
    'only one leading space is stripped from values': {
      chunks: ['data:  two\n\n'],
      want: [{ event: 'message', data: ' two', id: '' }],
    },
    'field without colon has an empty value': {
      chunks: ['data\n\n'],
      want: [{ event: 'message', data: '', id: '' }],
    },
    'unterminated trailing frame is dropped': {
      chunks: ['data: 1\n\ndata: 2'],
      want: [{ event: 'message', data: '1', id: '' }],
    },
    'unknown fields are ignored': {
      chunks: ['foo: bar\ndata: 1\n\n'],
      want: [{ event: 'message', data: '1', id: '' }],
    },
  };

  for (const [name, { chunks, want }] of Object.entries(cases)) {
    it(name, () => {
      assert.deepEqual(parse(chunks), want);
    });

    it(`${name} (byte by byte)`, () => {
      assert.deepEqual(parse(bytewise(chunks.join(''))), want);
    });
  }

  it('multi byte characters survive chunk boundaries at the string level', () => {
    const frames = parse(['data: héllo ', '✓\n\n']);
    assert.equal(frames[0].data, 'héllo ✓');
  });
});

describe('createSseParser work', () => {
  it('reads one long line arriving in many chunks in linear time', { timeout: 10_000 }, () => {
    const payload = 'x'.repeat(200_000);
    const frames = parse([...bytewise(`data: ${payload}`), '\n\n']);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].data, payload);
  });

  it('keeps a pending CR across chunks', () => {
    assert.deepEqual(parse(['data: 1\r', 'data: 2\r', '\r']), [
      { event: 'message', data: '1\n2', id: '' },
    ]);
  });
});
