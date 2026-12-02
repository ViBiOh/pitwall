/** @typedef {import('../../../protocol.js').PlanItem} PlanItem */
/** @typedef {import('../../../protocol.js').PlanSummary} PlanSummary */

/**
 * @param {PlanItem[]} a
 * @param {PlanItem[]} b
 * @returns {boolean}
 */
export function samePlan(a, b) {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return (
        item.id === other.id &&
        item.content === other.content &&
        item.activeForm === other.activeForm &&
        item.status === other.status
      );
    })
  );
}

/**
 * @param {PlanItem[]} items
 * @returns {PlanSummary|null}
 */
export function summarizePlan(items) {
  if (items.length === 0) {
    return null;
  }
  const active = items.find((item) => item.status === 'in_progress');
  return {
    done: items.filter((item) => item.status === 'completed').length,
    total: items.length,
    current: active ? (active.activeForm ?? active.content) : null,
  };
}

/**
 * @param {PlanItem[]} before
 * @param {PlanItem[]} after
 * @returns {PlanItem[]} items that were not completed and now are, for a screen reader to hear about
 */
export function newlyCompleted(before, after) {
  const open = new Set(before.filter((item) => item.status !== 'completed').map((item) => item.id));
  return after.filter((item) => item.status === 'completed' && open.has(item.id));
}

/** @type {Record<string, string>} */
const MARKS = { pending: '☐', in_progress: '◐', completed: '☑' };

/**
 * @param {string} status
 * @returns {string} the box drawn before a plan line
 */
export function planMark(status) {
  return MARKS[status] ?? MARKS.pending;
}

/**
 * @param {PlanSummary|null} plan
 * @returns {{text: string, title: string}|null} the progress a sidebar row shows, null without a plan
 */
export function planBadge(plan) {
  if (plan === null || plan.total === 0) {
    return null;
  }
  return {
    text: `${plan.done}/${plan.total}`,
    title: `${plan.done} of ${plan.total} plan steps done`,
  };
}

/**
 * @param {PlanItem[]} items
 * @returns {string} what the strip shows while collapsed: the step in progress, else what is left
 */
export function planHeadline(items) {
  const active = items.find((item) => item.status === 'in_progress');
  if (active) {
    return active.activeForm ?? active.content;
  }
  const next = items.find((item) => item.status === 'pending');
  return next ? `Next: ${next.content}` : 'All steps done';
}

/** @type {Record<string, string>} */
const STATUS_TEXT = { pending: 'Pending', in_progress: 'In progress', completed: 'Completed' };

/**
 * @param {string} status
 * @returns {string}
 */
export function planStatusText(status) {
  return STATUS_TEXT[status] ?? status;
}
