import {
  HOURS_PER_DAY,
  MS_PER_SECOND,
  SECONDS_PER_HOUR,
  SECONDS_PER_MINUTE,
} from '../constants.js';

/** @typedef {import('../../../protocol.js').BackgroundTask} BackgroundTask */

/** @type {Record<string, string>} */
export const TASK_KIND_LABELS = {
  subagent: 'Subagent',
  shell: 'Shell',
  monitor: 'Monitor',
  workflow: 'Workflow',
  other: 'Task',
};

/** @type {Record<string, string>} */
export const TASK_STATUS_LABELS = { pending: 'starting', running: 'running', paused: 'paused' };

/**
 * @param {number} count
 * @returns {string}
 */
export function backgroundLabel(count) {
  return `${count} running in background`;
}

/**
 * @param {number} count
 * @returns {string}
 */
export function queuedLabel(count) {
  return `${count} queued`;
}

/**
 * @param {number} count
 * @returns {string}
 */
export function stillRunningLabel(count) {
  return `${count} ${count === 1 ? 'task' : 'tasks'} still running`;
}

/**
 * @param {number} startedAt
 * @param {number} now
 * @returns {string} whole seconds, minutes or hours, whichever reads best
 */
export function taskElapsed(startedAt, now) {
  const seconds = Math.max(0, Math.floor((now - startedAt) / MS_PER_SECOND));
  if (seconds < SECONDS_PER_MINUTE) {
    return `${seconds}s`;
  }
  if (seconds < SECONDS_PER_HOUR) {
    return `${Math.floor(seconds / SECONDS_PER_MINUTE)}m ${seconds % SECONDS_PER_MINUTE}s`;
  }
  const hours = Math.floor(seconds / SECONDS_PER_HOUR);
  const minutes = Math.floor((seconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  return hours < HOURS_PER_DAY
    ? `${hours}h ${minutes}m`
    : `${Math.floor(hours / HOURS_PER_DAY)}d ${hours % HOURS_PER_DAY}h`;
}

/**
 * @param {BackgroundTask[]} before
 * @param {BackgroundTask[]} after
 * @returns {boolean} true when nothing a view shows has changed
 */
export function sameTasks(before, after) {
  return (
    before.length === after.length &&
    before.every((task, index) => {
      const other = after[index];
      return (
        task.taskId === other.taskId &&
        task.kind === other.kind &&
        task.description === other.description &&
        task.status === other.status &&
        task.startedAt === other.startedAt &&
        task.lastProgress === other.lastProgress
      );
    })
  );
}
