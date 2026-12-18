import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resetTime } from '../../src/web/js/lib/format.js';
import { quotaRows, quotaTitle } from '../../src/web/js/lib/quota.js';

/** @typedef {import('../../src/protocol.js').PlanQuota} PlanQuota */

const NOW = 1_000_000_000;
const HOUR = 3_600_000;
const WEEK_RESET = NOW + 72 * HOUR;

/** @param {number} percent @param {number | null} [resetsAt] */
const limit = (percent, resetsAt = NOW + 2 * HOUR) => ({ percent, resetsAt });

describe('quotaRows', () => {
  /** @type {Record<string, {quota: PlanQuota, rows: [string, number, string, string | null][]}>} */
  const cases = {
    'the 5 hour and weekly windows': {
      quota: { fiveHour: limit(42), week: limit(75, WEEK_RESET), models: [] },
      rows: [
        ['5h', 42, 'ok', '2h 0m'],
        ['Week', 75, 'warn', '3d 0h'],
      ],
    },
    'the most used model window, when ahead of the weekly one': {
      quota: {
        fiveHour: null,
        week: limit(10, WEEK_RESET),
        models: [
          { name: 'Opus', ...limit(30, WEEK_RESET) },
          { name: 'Fable', ...limit(95, WEEK_RESET) },
        ],
      },
      rows: [
        ['Week', 10, 'ok', '3d 0h'],
        ['Fable', 95, 'danger', '3d 0h'],
      ],
    },
    'no model row behind the weekly window': {
      quota: { fiveHour: null, week: limit(50), models: [{ name: 'Opus', ...limit(20) }] },
      rows: [['Week', 50, 'ok', '2h 0m']],
    },
    'a model row without a weekly window': {
      quota: { fiveHour: null, week: null, models: [{ name: 'Opus', ...limit(5) }] },
      rows: [['Opus', 5, 'ok', '2h 0m']],
    },
    'a window past its reset has started over': {
      quota: { fiveHour: limit(100, NOW), week: null, models: [] },
      rows: [['5h', 0, 'ok', null]],
    },
    'a window with no known reset keeps its percent': {
      quota: { fiveHour: limit(100, null), week: null, models: [] },
      rows: [['5h', 100, 'danger', null]],
    },
  };
  for (const [name, { quota, rows }] of Object.entries(cases)) {
    it(name, () => {
      assert.deepEqual(
        quotaRows(quota, NOW).map((row) => [row.label, row.percent, row.level, row.left]),
        rows,
      );
    });
  }
});

describe('quotaTitle', () => {
  it('describes every limit, the model ones too, and each row its own', () => {
    const quota = {
      fiveHour: limit(42),
      week: limit(10, NOW - 1),
      models: [{ name: 'Opus', ...limit(5, WEEK_RESET) }],
    };
    const lines = [
      `5 hour limit: 42% used, resets in 2h 0m (${resetTime(NOW + 2 * HOUR)})`,
      'Weekly limit: 0% used',
      `Opus weekly limit: 5% used, resets in 3d 0h (${resetTime(WEEK_RESET)})`,
    ];
    assert.equal(quotaTitle(quota, NOW), lines.join('\n'));
    assert.deepEqual(
      quotaRows(quota, NOW).map((row) => row.description),
      lines,
    );
  });
});
