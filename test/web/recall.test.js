import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { promptHistory, recallStep } from '../../src/web/js/lib/recall.js';

/**
 * @param {{kind: string, text?: string}[]} items in transcript order
 * @returns {import('../../src/web/js/lib/transcript.js').Transcript}
 */
function transcriptOf(items) {
  const order = items.map((_item, index) => `i${index}`);
  return /** @type {any} */ ({
    order,
    items: Object.fromEntries(items.map((item, index) => [`i${index}`, item])),
  });
}

describe('promptHistory', () => {
  const cases = {
    'no transcript': { transcript: null, want: [] },
    'the prompts, newest first, without the replies': {
      transcript: transcriptOf([
        { kind: 'user', text: 'first' },
        { kind: 'assistant', text: 'ok' },
        { kind: 'user', text: 'second' },
      ]),
      want: ['second', 'first'],
    },
    'a prompt sent twice in a row once, twice apart twice': {
      transcript: transcriptOf([
        { kind: 'user', text: 'retry' },
        { kind: 'user', text: 'other' },
        { kind: 'user', text: 'retry' },
        { kind: 'user', text: 'retry' },
      ]),
      want: ['retry', 'other', 'retry'],
    },
    'no blank prompt, as sent with images only': {
      transcript: transcriptOf([
        { kind: 'user', text: 'look' },
        { kind: 'user', text: '  ' },
      ]),
      want: ['look'],
    },
  };
  for (const [name, { transcript, want }] of Object.entries(cases)) {
    it(`reads ${name}`, () => {
      assert.deepEqual(promptHistory(transcript), want);
    });
  }
});

describe('recallStep', () => {
  const history = ['newest', 'older'];
  /** @type {Record<string, [number, 1|-1, {position: number, text: string}|null]>} */
  const cases = {
    'up from the empty box': [-1, 1, { position: 0, text: 'newest' }],
    'up again': [0, 1, { position: 1, text: 'older' }],
    'up past the oldest': [1, 1, null],
    'down to a newer prompt': [1, -1, { position: 0, text: 'newest' }],
    'down past the newest, back to the empty box': [0, -1, { position: -1, text: '' }],
    'down from the empty box': [-1, -1, null],
  };
  for (const [name, [position, direction, want]] of Object.entries(cases)) {
    it(`steps ${name}`, () => {
      assert.deepEqual(recallStep(history, position, direction), want);
    });
  }

  it('has nothing to step to without prompts', () => {
    assert.equal(recallStep([], -1, 1), null);
  });
});
