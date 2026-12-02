import { MAX_TASKS, TASK_TEXT_MAX_CHARS } from './constants.js';

/** @typedef {import('./sdk.js').SDKMessage} SDKMessage */
/** @typedef {import('../protocol.js').BackgroundTask} BackgroundTask */
/** @typedef {Extract<SDKMessage, {subtype: 'background_tasks_changed'}>} LevelMessage */
/** @typedef {Extract<SDKMessage, {subtype: 'task_progress'}>} ProgressMessage */
/** @typedef {Extract<SDKMessage, {subtype: 'task_updated'}>} UpdatedMessage */

/** @type {Map<string, BackgroundTask['kind']>} */
const KINDS = new Map(
  /** @type {const} */ ([
    ['local_bash', 'shell'],
    ['local_agent', 'subagent'],
    ['remote_agent', 'subagent'],
    ['in_process_teammate', 'subagent'],
    ['local_workflow', 'workflow'],
    ['monitor_mcp', 'monitor'],
    ['monitor_ws', 'monitor'],
    ['mcp_task', 'monitor'],
  ]),
);

/** @type {BackgroundTask['status'][]} */
const LIVE_STATUSES = ['pending', 'running', 'paused'];

/** @param {string} text */
export const clipTaskText = (text) =>
  text.length > TASK_TEXT_MAX_CHARS ? `${text.slice(0, TASK_TEXT_MAX_CHARS - 1)}…` : text;

/**
 * Membership comes only from background_tasks_changed, which the SDK defines as the full level
 * so that a missed start or end event cannot leave a task stuck as running. The other messages
 * only refine a task that is already listed.
 * @param {{now: () => number}} options
 */
export function createTaskTracker({ now }) {
  /** @type {Map<string, {runId: string | undefined, task: BackgroundTask}>} */
  let live = new Map();
  let published = '[]';

  /** @returns {BackgroundTask[] | null} the new list, or null when nothing visible changed */
  function publish() {
    const tasks = [...live.values()].map(({ task }) => task);
    const json = JSON.stringify(tasks);
    if (json === published) {
      return null;
    }
    published = json;
    return tasks;
  }

  /**
   * A frame of an earlier or later run of a resumed task says nothing about the listed one.
   * @param {string} taskId
   * @param {string | undefined} runId
   */
  function find(taskId, runId) {
    const found = live.get(taskId);
    return found && found.runId === runId ? found : undefined;
  }

  return {
    /**
     * @param {LevelMessage | ProgressMessage | UpdatedMessage} message
     * @returns {BackgroundTask[] | null}
     */
    apply(message) {
      if (message.subtype === 'background_tasks_changed') {
        const next = new Map();
        for (const entry of message.tasks) {
          if (entry.ambient || next.size >= MAX_TASKS) {
            continue;
          }
          const kept = find(entry.task_id, entry.run_id)?.task;
          next.set(entry.task_id, {
            runId: entry.run_id,
            task: {
              taskId: entry.task_id,
              kind: KINDS.get(entry.task_type) ?? 'other',
              description: clipTaskText(entry.description),
              status: kept?.status ?? 'running',
              startedAt: kept?.startedAt ?? now(),
              lastProgress: kept?.lastProgress ?? null,
            },
          });
        }
        live = next;
      } else if (message.subtype === 'task_progress') {
        const found = find(message.task_id, message.run_id);
        if (found && message.summary) {
          found.task = { ...found.task, lastProgress: clipTaskText(message.summary) };
        }
      } else {
        const found = find(message.task_id, message.run_id);
        const { description } = message.patch;
        const status = LIVE_STATUSES.find((candidate) => candidate === message.patch.status);
        if (found) {
          found.task = {
            ...found.task,
            ...(status && { status }),
            ...(description && { description: clipTaskText(description) }),
          };
        }
      }
      return publish();
    },
  };
}
