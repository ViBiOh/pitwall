import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  newlyCompleted,
  planBadge,
  planHeadline,
  planMark,
  planStatusText,
  samePlan,
  summarizePlan,
} from '../../src/web/js/lib/plan.js';

/** @typedef {import('../../src/protocol.js').PlanItem} PlanItem */

/**
 * @param {string} itemId
 * @param {PlanItem['status']} status
 * @param {Partial<PlanItem>} [extra]
 * @returns {PlanItem}
 */
const item = (itemId, status, extra = {}) => ({
  id: itemId,
  content: `Do ${itemId}`,
  activeForm: `Doing ${itemId}`,
  status,
  ...extra,
});

describe('summarizePlan', () => {
  const cases = new Map([
    ['no items', { items: [], want: null }],
    [
      'progress and the active step',
      {
        items: [item('a', 'completed'), item('b', 'in_progress'), item('c', 'pending')],
        want: { done: 1, total: 3, current: 'Doing b' },
      },
    ],
    [
      'an active step without an active form',
      {
        items: [item('a', 'in_progress', { activeForm: undefined })],
        want: { done: 0, total: 1, current: 'Do a' },
      },
    ],
    [
      'nothing active',
      {
        items: [item('a', 'completed'), item('b', 'pending')],
        want: { done: 1, total: 2, current: null },
      },
    ],
  ]);
  for (const [name, { items, want }] of cases) {
    it(name, () => assert.deepEqual(summarizePlan(items), want));
  }
});

describe('planHeadline', () => {
  const cases = new Map([
    ['the active form', [[item('a', 'completed'), item('b', 'in_progress')], 'Doing b']],
    [
      'the content when there is no active form',
      [[item('a', 'in_progress', { activeForm: undefined })], 'Do a'],
    ],
    [
      'the next step when nothing is active',
      [[item('a', 'completed'), item('b', 'pending')], 'Next: Do b'],
    ],
    ['a finished plan', [[item('a', 'completed')], 'All steps done']],
  ]);
  for (const [name, [items, want]] of cases) {
    it(name, () => assert.equal(planHeadline(/** @type {PlanItem[]} */ (items)), want));
  }
});

describe('planBadge', () => {
  it('shows done over total with a spoken title', () => {
    assert.deepEqual(planBadge({ done: 3, total: 7, current: null }), {
      text: '3/7',
      title: '3 of 7 plan steps done',
    });
  });

  it('is absent without a plan', () => {
    assert.equal(planBadge(null), null);
    assert.equal(planBadge({ done: 0, total: 0, current: null }), null);
  });
});

describe('newlyCompleted', () => {
  const cases = new Map([
    [
      'a step that just completed',
      {
        before: [item('a', 'in_progress'), item('b', 'pending')],
        after: [item('a', 'completed'), item('b', 'in_progress')],
        want: ['a'],
      },
    ],
    [
      'a step that was already done',
      {
        before: [item('a', 'completed')],
        after: [item('a', 'completed'), item('b', 'pending')],
        want: [],
      },
    ],
    [
      'a step that is new and already done',
      { before: [], after: [item('a', 'completed')], want: [] },
    ],
    [
      'several at once',
      {
        before: [item('a', 'pending'), item('b', 'in_progress')],
        after: [item('a', 'completed'), item('b', 'completed')],
        want: ['a', 'b'],
      },
    ],
  ]);
  for (const [name, { before, after, want }] of cases) {
    it(name, () =>
      assert.deepEqual(
        newlyCompleted(before, after).map((done) => done.id),
        want,
      ),
    );
  }
});

describe('plan marks', () => {
  const marks = new Map([
    ['pending', '☐'],
    ['in_progress', '◐'],
    ['completed', '☑'],
    ['unknown', '☐'],
  ]);
  for (const [status, mark] of marks) {
    it(`${status} is ${mark}`, () => assert.equal(planMark(status), mark));
  }

  const texts = new Map([
    ['pending', 'Pending'],
    ['in_progress', 'In progress'],
    ['completed', 'Completed'],
    ['unknown', 'unknown'],
  ]);
  for (const [status, text] of texts) {
    it(`${status} reads ${text}`, () => assert.equal(planStatusText(status), text));
  }
});

describe('samePlan', () => {
  const base = [item('a', 'pending')];
  const cases = new Map([
    ['equal', [base, [item('a', 'pending')], true]],
    ['other length', [base, [], false]],
    ['other id', [base, [item('b', 'pending')], false]],
    ['other status', [base, [item('a', 'completed')], false]],
    ['other content', [base, [item('a', 'pending', { content: 'x' })], false]],
    ['other active form', [base, [item('a', 'pending', { activeForm: 'x' })], false]],
  ]);
  for (const [name, [left, right, want]] of cases) {
    it(name, () =>
      assert.equal(
        samePlan(/** @type {PlanItem[]} */ (left), /** @type {PlanItem[]} */ (right)),
        want,
      ),
    );
  }
});
