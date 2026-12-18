import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQuota, toPlanQuota } from '../../src/server/quota.js';
import { planUsage } from '../helpers/sdk-fixtures.js';
import { settle } from '../helpers/wait.js';

const RESET = '2026-12-18T15:00:00.000Z';
const RESET_MS = Date.parse(RESET);

/** @param {number | null} utilization @param {string | null} [resetsAt] */
const limit = (utilization, resetsAt = RESET) => ({ utilization, resets_at: resetsAt });

test('the usage answer becomes the plan quota', () => {
  /** @type {Record<string, {usage: unknown, quota: import('../../src/protocol.js').PlanQuota | null}>} */
  const cases = {
    'an account without plan limits': { usage: planUsage(null), quota: null },
    'limits said available but missing': {
      usage: { ...planUsage(null), rate_limits_available: true },
      quota: null,
    },
    'a shape the SDK no longer has': { usage: 'usage', quota: null },
    'no window holds a usable number': {
      usage: planUsage({ five_hour: limit(null), seven_day: limit(-1), seven_day_opus: null }),
      quota: null,
    },
    'the two main windows, rounded': {
      usage: planUsage({ five_hour: limit(42.4), seven_day: limit(17.6) }),
      quota: {
        fiveHour: { percent: 42, resetsAt: RESET_MS },
        week: { percent: 18, resetsAt: RESET_MS },
        models: [],
      },
    },
    'a reset time that is not a date': {
      usage: planUsage({ five_hour: limit(5, 'soon'), seven_day: limit(6, null) }),
      quota: {
        fiveHour: { percent: 5, resetsAt: null },
        week: { percent: 6, resetsAt: null },
        models: [],
      },
    },
    'model windows, the scoped ones cleaned and not repeated': {
      usage: planUsage({
        seven_day: limit(10),
        seven_day_opus: limit(30),
        seven_day_sonnet: null,
        model_scoped: [
          { display_name: 'Opus', ...limit(99) },
          { display_name: 'Fa\u0000ble\n', ...limit(50) },
          { display_name: 7, ...limit(1) },
          { display_name: 'Haiku', ...limit(null) },
        ],
      }),
      quota: {
        fiveHour: null,
        week: { percent: 10, resetsAt: RESET_MS },
        models: [
          { name: 'Opus', percent: 30, resetsAt: RESET_MS },
          { name: 'Fa ble', percent: 50, resetsAt: RESET_MS },
        ],
      },
    },
  };
  for (const [name, { usage, quota }] of Object.entries(cases)) {
    assert.deepEqual(toPlanQuota(usage), quota, name);
  }
});

test('asks made while a read runs become one more read, with the newest reader', async () => {
  let changes = 0;
  const quota = createQuota({ onChange: () => (changes += 1) });
  /** @type {string[]} */
  const reads = [];
  /** @type {(value: unknown) => void} */
  let answer = () => {};
  /** @param {string} name */
  const reader = (name) => () => {
    reads.push(name);
    return new Promise((resolve) => {
      answer = resolve;
    });
  };

  quota.refresh(reader('first'));
  quota.refresh(reader('second'));
  quota.refresh(reader('third'));
  assert.deepEqual(reads, ['first']);
  answer(planUsage({ five_hour: limit(1) }));
  await settle();
  assert.deepEqual(reads, ['first', 'third']);
  assert.equal(quota.current()?.fiveHour?.percent, 1);

  answer(planUsage({ five_hour: limit(1) }));
  await settle();
  assert.equal(changes, 1, 'the same limits again change nothing');

  quota.refresh(reader('fourth'));
  answer(null);
  await settle();
  assert.equal(quota.current()?.fiveHour?.percent, 1, 'a failed read keeps what was known');

  quota.refresh(reader('fifth'));
  answer(planUsage(null));
  await settle();
  assert.deepEqual([quota.current(), changes], [null, 2]);
  assert.deepEqual(reads, ['first', 'third', 'fourth', 'fifth']);
});
