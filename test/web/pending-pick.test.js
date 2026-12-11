import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createPendingPick } from '../../src/web/js/lib/pending-pick.js';

/**
 * @typedef {['show', string, string]
 *   | ['begin', string]
 *   | ['settle', number, string|null, string|null]} Step
 * show: the reported value and the value shown; begin: the pick; settle: the ticket (1 for the
 * first pick), the outcome and the value put back
 */

describe('createPendingPick', () => {
  /** @type {Record<string, Step[]>} */
  const cases = {
    'shows the reported value with no pick': [
      ['show', 'a', 'a'],
      ['show', 'b', 'b'],
    ],
    'keeps a pick on screen until the server reports it': [
      ['show', 'a', 'a'],
      ['begin', 'b'],
      ['show', 'a', 'b'],
      ['settle', 1, 'b', null],
      ['show', 'a', 'b'],
      ['show', 'b', 'b'],
      ['show', 'a', 'a'],
    ],
    'drops a pick once the server reports a value of its own': [
      ['show', 'a', 'a'],
      ['begin', 'b'],
      ['show', 'c', 'c'],
    ],
    'puts the confirmed value back when the pick fails': [
      ['show', 'a', 'a'],
      ['begin', 'b'],
      ['settle', 1, null, 'a'],
      ['show', 'a', 'a'],
    ],
    'ignores the late reply of an older pick': [
      ['show', 'a', 'a'],
      ['begin', 'b'],
      ['begin', 'c'],
      ['settle', 2, 'c', null],
      ['settle', 1, 'b', null],
      ['show', 'a', 'c'],
    ],
    'ignores the late failure of an older pick': [
      ['show', 'a', 'a'],
      ['begin', 'b'],
      ['begin', 'c'],
      ['settle', 1, null, null],
      ['show', 'a', 'c'],
    ],
  };
  for (const [name, steps] of Object.entries(cases)) {
    it(name, () => {
      const pick = createPendingPick();
      steps.forEach((step, index) => {
        const label = `step ${index + 1}`;
        if (step[0] === 'show') {
          assert.equal(pick.show(step[1]), step[2], label);
        } else if (step[0] === 'begin') {
          pick.begin(step[1]);
        } else {
          assert.equal(pick.settle(step[1], step[2]), step[3], label);
        }
      });
    });
  }
});
