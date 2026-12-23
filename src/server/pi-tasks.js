import { MAX_TASKS, TASK_TEXT_MAX_CHARS } from './constants.js';
import { isRecord } from './record.js';
import { cleanText } from './text.js';

/** @typedef {import('../protocol.js').BackgroundTask} BackgroundTask */
/** @typedef {Record<string, unknown>} PiRecord */

// pi-subagents publishes its background runs to an RPC host as this one widget line
export const SUBAGENTS_WIDGET = 'subagent-async';
const SNAPSHOT_PREFIX = 'PI_SUBAGENT_ASYNC_JSON:';
const SNAPSHOT_KIND = 'pi-subagents.async-status-snapshot';

/** @type {Map<unknown, BackgroundTask['status']>} */
const LIVE_STATES = new Map([
  ['queued', 'pending'],
  ['running', 'running'],
  ['paused', 'paused'],
]);

// A run id goes on the command line that stops it
const RUN_ID_RE = /^[\w.-]{1,128}$/;

/** @param {unknown} value */
const countOf = (value) => (typeof value === 'number' && value > 0 ? value : 0);

/**
 * @param {unknown} activity
 * @returns {string}
 */
function describeActivity(activity) {
  if (!isRecord(activity)) {
    return '';
  }
  const tools = countOf(activity.toolCount);
  const turns = countOf(activity.turnCount);
  return [
    typeof activity.currentTool === 'string' ? activity.currentTool : '',
    tools > 0 ? `${tools} ${tools === 1 ? 'tool' : 'tools'}` : '',
    turns > 0 ? `${turns} ${turns === 1 ? 'turn' : 'turns'}` : '',
  ]
    .filter((part) => part !== '')
    .join(', ');
}

/**
 * The progress line of the running step, else what the run itself is doing.
 * @param {PiRecord} run
 * @returns {string | null}
 */
function progressOf(run) {
  const steps = Array.isArray(run.children) ? run.children.filter(isRecord) : [];
  const step = steps.find((child) => child.state === 'running');
  const text =
    (typeof step?.progressText === 'string' ? step.progressText : '') ||
    describeActivity(step?.activity) ||
    describeActivity(run.activity);
  return cleanText(text, TASK_TEXT_MAX_CHARS) || null;
}

/**
 * @param {PiRecord} request an extension_ui_request of method setWidget
 * @returns {PiRecord[] | null} the runs of the snapshot, null for any other widget
 */
function runsOf(request) {
  if (request.widgetKey !== SUBAGENTS_WIDGET) {
    return null;
  }
  const [line] = Array.isArray(request.widgetLines) ? request.widgetLines : [];
  if (typeof line !== 'string' || !line.startsWith(SNAPSHOT_PREFIX)) {
    return [];
  }
  let snapshot;
  try {
    snapshot = JSON.parse(line.slice(SNAPSHOT_PREFIX.length));
  } catch {
    return [];
  }
  if (!isRecord(snapshot) || snapshot.kind !== SNAPSHOT_KIND || snapshot.version !== 1) {
    return [];
  }
  return Array.isArray(snapshot.runs) ? snapshot.runs.filter(isRecord) : [];
}

/**
 * The background runs of pi-subagents as background tasks. The widget comes again every few
 * hundred milliseconds, so a list is published only when it changed.
 * @param {{now: () => number}} deps
 */
export function createPiTaskTracker({ now }) {
  /** @type {Map<string, number>} */
  let firstSeen = new Map();
  let published = '[]';

  return {
    /**
     * @param {PiRecord} request an extension_ui_request of method setWidget
     * @returns {BackgroundTask[] | null} the new list, or null when the widget is another one or nothing changed
     */
    apply(request) {
      const runs = runsOf(request);
      if (runs === null) {
        return null;
      }
      /** @type {BackgroundTask[]} */
      const tasks = [];
      /** @type {Map<string, number>} */
      const seen = new Map();
      for (const run of runs) {
        const status = LIVE_STATES.get(run.state);
        const taskId = typeof run.id === 'string' ? run.id : '';
        if (status === undefined || !RUN_ID_RE.test(taskId) || seen.has(taskId)) {
          continue;
        }
        const startedAt = firstSeen.get(taskId) ?? now();
        seen.set(taskId, startedAt);
        tasks.push({
          taskId,
          kind: run.kind === 'workflow' ? 'workflow' : 'subagent',
          description: cleanText(run.label, TASK_TEXT_MAX_CHARS) || 'subagent',
          status,
          startedAt,
          lastProgress: progressOf(run),
        });
        if (tasks.length === MAX_TASKS) {
          break;
        }
      }
      firstSeen = seen;
      const json = JSON.stringify(tasks);
      if (json === published) {
        return null;
      }
      published = json;
      return tasks;
    },
  };
}
