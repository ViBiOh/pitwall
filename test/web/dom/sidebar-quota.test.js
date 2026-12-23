import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {} from '../helpers/wire-events.js';
import { all, one, toneOf } from './dom.js';
import {} from './state.js';
import { setupSidebar, sidebar, stateOf } from './sidebar-harness.js';

/** @typedef {import('../../../src/protocol.js').PastSession} PastSession */
/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */

setupSidebar();

describe('plan quota', () => {
  const HOUR = 3_600_000;
  /**
   * @param {import('../../../src/protocol.js').PlanQuota | null} quota
   * @param {number} now
   */
  const showQuota = (quota, now) =>
    sidebar.update(stateOf([], [{ type: 'stream/sessions', sessions: [], quota }]), now);
  const block = () => one(sidebar.el, '.quota');
  const rows = () =>
    all(block(), '.quota-row').map((row) => {
      const meter = /** @type {HTMLProgressElement} */ (one(row, '.quota-meter'));
      return [
        one(row, '.quota-label').textContent,
        Number(meter.value),
        toneOf(meter),
        one(row, '.quota-percent').textContent,
        one(row, '.quota-left').textContent,
        all(row, '.icon-hourglass').length,
      ];
    });
  const quota = {
    fiveHour: { percent: 42, resetsAt: 2 * HOUR + 10 * 60_000 },
    week: { percent: 120, resetsAt: 76 * HOUR },
    models: [],
  };

  it('is hidden without plan limits', () => {
    showQuota(null, 0);
    assert.equal(block().hidden, true);
  });

  it('shows each window with its bar, percent and the time left before its reset', () => {
    showQuota(quota, 0);
    assert.equal(block().hidden, false);
    assert.deepEqual(rows(), [
      ['5h', 42, 'ok', '42%', '2h 10m', 1],
      ['Week', 100, 'danger', '120%', '3d 4h', 1],
    ]);
    assert.match(block().title, /^5 hour limit: 42% used, resets in 2h 10m/);
  });

  it('counts down with the clock, and a window past its reset reads 0 until the next read', () => {
    showQuota(quota, HOUR);
    assert.equal(rows()[0][4], '1h 10m');
    showQuota(quota, 3 * HOUR);
    assert.deepEqual(rows()[0], ['5h', 0, 'ok', '0%', '', 0]);
  });
});
