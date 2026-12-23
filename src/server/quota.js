import { MODEL_TEXT_MAX_CHARS } from './constants.js';
import { cleanText } from './text.js';

/** @typedef {import('../protocol.js').PlanQuota} PlanQuota */
/** @typedef {import('../protocol.js').QuotaWindow} QuotaWindow */
/** @typedef {import('../protocol.js').ModelQuotaWindow} ModelQuotaWindow */
/** @typedef {() => Promise<unknown>} ReadUsage  resolves null when nothing could be read, never rejects */
/** @typedef {ReturnType<typeof createQuota>} Quota */

const MODEL_WINDOWS = [
  ['seven_day_opus', 'Opus'],
  ['seven_day_sonnet', 'Sonnet'],
];

/**
 * @param {unknown} value
 * @returns {QuotaWindow | null}
 */
function toWindow(value) {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { utilization, resets_at: resetsAt } = /** @type {Record<string, unknown>} */ (value);
  if (typeof utilization !== 'number' || !Number.isFinite(utilization) || utilization < 0) {
    return null;
  }
  const reset = typeof resetsAt === 'string' ? Date.parse(resetsAt) : Number.NaN;
  return { percent: Math.round(utilization), resetsAt: Number.isNaN(reset) ? null : reset };
}

/**
 * The usage answer is experimental in the SDK, so a shape it no longer has reads as no limits.
 * @param {unknown} usage
 * @returns {PlanQuota | null}
 */
export function toPlanQuota(usage) {
  if (typeof usage !== 'object' || usage === null) {
    return null;
  }
  const { rate_limits_available: available, rate_limits: limits } =
    /** @type {Record<string, unknown>} */ (usage);
  if (available !== true || typeof limits !== 'object' || limits === null) {
    return null;
  }
  const windows = /** @type {Record<string, unknown>} */ (limits);
  /** @type {ModelQuotaWindow[]} */
  const models = [];
  for (const [key, name] of MODEL_WINDOWS) {
    const limit = toWindow(windows[key]);
    if (limit !== null) {
      models.push({ name, ...limit });
    }
  }
  for (const scoped of Array.isArray(windows.model_scoped) ? windows.model_scoped : []) {
    const limit = toWindow(scoped);
    const label = scoped?.display_name;
    const name = typeof label === 'string' ? cleanText(label, MODEL_TEXT_MAX_CHARS) : '';
    if (limit !== null && name !== '' && !models.some((model) => model.name === name)) {
      models.push({ name, ...limit });
    }
  }
  const fiveHour = toWindow(windows.five_hour);
  const week = toWindow(windows.seven_day);
  if (fiveHour === null && week === null && models.length === 0) {
    return null;
  }
  return { fiveHour, week, models };
}

/**
 * Every session reads the limits of the same account, so one read runs at a time and the asks
 * made meanwhile become a single read once it ends.
 * @param {{onChange: () => void}} deps
 */
export function createQuota({ onChange }) {
  /** @type {PlanQuota | null} */
  let quota = null;
  /** @type {ReadUsage | null} */
  let pending = null;
  let reading = false;

  async function run() {
    reading = true;
    try {
      while (pending !== null) {
        const read = pending;
        pending = null;
        const usage = await read();
        if (usage === null) {
          continue;
        }
        const next = toPlanQuota(usage);
        if (JSON.stringify(next) !== JSON.stringify(quota)) {
          quota = next;
          onChange();
        }
      }
    } finally {
      reading = false;
    }
  }

  return {
    current: () => quota,

    /** @param {ReadUsage} read */
    refresh(read) {
      pending = read;
      if (!reading) {
        void run();
      }
    },
  };
}
