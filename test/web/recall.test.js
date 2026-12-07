import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { promptHistory, recallFromKey, recallStep } from '../../src/web/js/lib/recall.js';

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

describe('recallFromKey', () => {
  const plain = {
    key: 'ArrowUp',
    defaultPrevented: false,
    isComposing: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  };
  const empty = { value: '', selectionStart: 0, selectionEnd: 0, disabled: false };
  const history = ['newest', 'older'];
  const shown = { history, position: 0 };
  /** @type {Record<string, {input?: Partial<typeof plain>, box?: Partial<typeof empty>, recall?: typeof shown|null, history?: string[], want: unknown}>} */
  const cases = {
    'up in an empty box recalls the newest prompt': {
      want: { recall: { history, position: 0 }, text: 'newest' },
    },
    'up again goes one older': {
      recall: shown,
      box: { value: 'newest', selectionStart: 0, selectionEnd: 0 },
      want: { recall: { history, position: 1 }, text: 'older' },
    },
    'down from the newest returns to the empty box': {
      input: { key: 'ArrowDown' },
      recall: shown,
      box: { value: 'newest', selectionStart: 6, selectionEnd: 6 },
      want: { recall: null, text: '' },
    },
    'up past the oldest does nothing': {
      recall: { history, position: 1 },
      box: { value: 'older', selectionStart: 0, selectionEnd: 0 },
      want: null,
    },
    'up with no history does nothing': { history: [], want: null },
    'down without a recall does nothing': { input: { key: 'ArrowDown' }, want: null },
    'up in a box with text does nothing': {
      box: { value: 'draft', selectionStart: 0, selectionEnd: 0 },
      want: null,
    },
    'up with the caret below the first line does nothing': {
      recall: shown,
      box: { value: 'a\nb', selectionStart: 3, selectionEnd: 3 },
      want: null,
    },
    'down with the caret above the last line does nothing': {
      input: { key: 'ArrowDown' },
      recall: shown,
      box: { value: 'a\nb', selectionStart: 0, selectionEnd: 0 },
      want: null,
    },
    'another key does nothing': { input: { key: 'a' }, want: null },
    'a handled key does nothing': { input: { defaultPrevented: true }, want: null },
    'a composition does nothing': { input: { isComposing: true }, want: null },
    'a modifier does nothing': { input: { shiftKey: true }, want: null },
    'a disabled box does nothing': { box: { disabled: true }, want: null },
  };
  for (const [name, spec] of Object.entries(cases)) {
    it(name, { concurrency: true }, () => {
      const { input = {}, box = {}, recall = null, history: loaded = history, want } = spec;
      const result = recallFromKey(
        { ...plain, ...input },
        { ...empty, ...box },
        recall,
        () => loaded,
      );
      assert.deepEqual(result, want);
    });
  }
});
