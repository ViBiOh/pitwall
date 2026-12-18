import { meterLevel, resetTime, timeLeft } from './format.js';

/** @typedef {import('../../../protocol.js').PlanQuota} PlanQuota */
/** @typedef {import('../../../protocol.js').QuotaWindow} QuotaWindow */
/** @typedef {{label: string, name: string, limit: QuotaWindow}} QuotaEntry */
/** @typedef {{label: string, percent: number, level: 'ok'|'warn'|'danger', left: string|null, description: string}} QuotaRow */

/**
 * @param {QuotaWindow} limit
 * @param {number} now
 * @returns {number | null} the reset time when it is still ahead
 */
const resetAhead = ({ resetsAt }, now) => (resetsAt !== null && resetsAt > now ? resetsAt : null);

/**
 * A limit past its reset has started over, though the server reads it again only after a turn.
 * @param {QuotaWindow} limit
 * @param {number} now
 */
const used = (limit, now) => (limit.resetsAt !== null && limit.resetsAt <= now ? 0 : limit.percent);

/**
 * @param {QuotaEntry} entry
 * @param {number} now
 * @returns {string}
 */
function describe({ name, limit }, now) {
  const reset = resetAhead(limit, now);
  const usage = `${name}: ${used(limit, now)}% used`;
  return reset === null
    ? usage
    : `${usage}, resets in ${timeLeft(reset - now)} (${resetTime(reset)})`;
}

/**
 * @param {QuotaEntry} entry
 * @param {number} now
 * @returns {QuotaRow}
 */
function toRow(entry, now) {
  const percent = used(entry.limit, now);
  const reset = resetAhead(entry.limit, now);
  return {
    label: entry.label,
    percent,
    level: meterLevel(percent),
    left: reset === null ? null : timeLeft(reset - now),
    description: describe(entry, now),
  };
}

/**
 * @param {PlanQuota} quota
 * @returns {{main: QuotaEntry[], models: QuotaEntry[]}}
 */
function entriesOf({ fiveHour, week, models }) {
  return {
    main: [
      ...(fiveHour === null ? [] : [{ label: '5h', name: '5 hour limit', limit: fiveHour }]),
      ...(week === null ? [] : [{ label: 'Week', name: 'Weekly limit', limit: week }]),
    ],
    models: models.map((model) => ({
      label: model.name,
      name: `${model.name} weekly limit`,
      limit: model,
    })),
  };
}

/**
 * The most used model limit gets a row only when it is ahead of the weekly one, since it then
 * blocks first.
 * @param {PlanQuota} quota
 * @param {number} now
 * @returns {QuotaRow[]}
 */
export function quotaRows(quota, now) {
  const { main, models } = entriesOf(quota);
  const top = models.reduce(
    (best, entry) =>
      best === null || used(entry.limit, now) > used(best.limit, now) ? entry : best,
    /** @type {QuotaEntry | null} */ (null),
  );
  const week = quota.week === null ? null : used(quota.week, now);
  const shown = [...main];
  if (top !== null && (week === null || used(top.limit, now) > week)) {
    shown.push(top);
  }
  return shown.map((entry) => toRow(entry, now));
}

/**
 * @param {PlanQuota} quota
 * @param {number} now
 * @returns {string} every limit, the model ones too, one per line
 */
export function quotaTitle(quota, now) {
  const { main, models } = entriesOf(quota);
  return [...main, ...models].map((entry) => describe(entry, now)).join('\n');
}
