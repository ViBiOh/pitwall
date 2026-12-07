import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { keepActive, wrapIndex } from '../../src/web/js/lib/listbox.js';

describe('wrapIndex', () => {
  const cases = {
    'forward in the middle': { index: 1, step: 1, length: 4, want: 2 },
    'backward in the middle': { index: 2, step: -1, length: 4, want: 1 },
    'forward past the end wraps to the start': { index: 3, step: 1, length: 4, want: 0 },
    'backward past the start wraps to the end': { index: 0, step: -1, length: 4, want: 3 },
    'forward from no row lands on the first': { index: -1, step: 1, length: 4, want: 0 },
    'a single row stays': { index: 0, step: 1, length: 1, want: 0 },
    'no row stays at zero': { index: 0, step: 1, length: 0, want: 0 },
  };
  for (const [name, { index, step, length, want }] of Object.entries(cases)) {
    it(name, { concurrency: true }, () => {
      assert.equal(wrapIndex(index, step, length), want);
    });
  }
});

describe('keepActive', () => {
  const cases = {
    'the previous row is still there': { key: 'b', keys: ['a', 'b', 'c'], want: 1 },
    'the previous row is gone': { key: 'x', keys: ['a', 'b'], want: 0 },
    'no previous row': { key: undefined, keys: ['a', 'b'], want: 0 },
    'an empty list': { key: 'a', keys: [], want: 0 },
  };
  for (const [name, { key, keys, want }] of Object.entries(cases)) {
    it(name, { concurrency: true }, () => {
      assert.equal(keepActive(key, keys), want);
    });
  }
});
