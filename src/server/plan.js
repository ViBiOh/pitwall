import { MAX_PLAN_ITEMS, PLAN_TEXT_MAX_CHARS } from './constants.js';

/** @typedef {import('../protocol.js').PlanItem} PlanItem */
/** @typedef {import('../protocol.js').PlanStatus} PlanStatus */
/** @typedef {import('../protocol.js').PlanSummary} PlanSummary */
/** @typedef {{source: 'todo' | 'task' | null, items: PlanItem[]}} PlanState */

/** @type {PlanStatus[]} */
const STATUSES = ['pending', 'in_progress', 'completed'];
const TRACKED_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList']);
// Calls whose result never came back, for example an interrupted turn, must not pile up
const MAX_OPEN_CALLS = 64;
const TASK_CREATED_RE = /^Task #(\S{1,32}) created/;

/** @param {string} text */
const clip = (text) =>
  text.length > PLAN_TEXT_MAX_CHARS ? `${text.slice(0, PLAN_TEXT_MAX_CHARS - 1)}…` : text;

/** @param {unknown} value */
const readText = (value) => (typeof value === 'string' && value.trim() !== '' ? clip(value) : null);

/** @param {unknown} value */
const readStatus = (value) => STATUSES.find((status) => status === value);

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {unknown} value */
const readId = (value) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 32) : null;

/**
 * @param {PlanItem[]} items
 * @returns {PlanSummary | null}
 */
export function summarizePlan(items) {
  if (items.length === 0) {
    return null;
  }
  const current = items.find((item) => item.status === 'in_progress');
  return {
    done: items.filter((item) => item.status === 'completed').length,
    total: items.length,
    current: current ? (current.activeForm ?? current.content) : null,
  };
}

/**
 * Keeps the plan Claude Code writes: TodoWrite replaces the whole list, the task tools edit it
 * one item at a time. A call counts when its result says it worked, so a denied or failed call
 * leaves the plan alone.
 * @param {PlanState} [seed] the plan rebuilt from a transcript, so that a resumed session goes on
 */
export function createPlanTracker(seed) {
  /** @type {PlanState} */
  let state = { source: seed?.source ?? null, items: seed?.items ?? [] };
  let created = state.items.length;
  let published = JSON.stringify(state.items);
  /** @type {Map<string, {name: string, input: Record<string, unknown>}>} */
  const open = new Map();

  /** @param {PlanItem[]} items */
  function replace(items, source = state.source) {
    state = { source, items };
  }

  /** @param {Record<string, unknown>} input */
  function applyTodoWrite(input) {
    const todos = Array.isArray(input.todos) ? input.todos : [];
    replace(
      todos.slice(0, MAX_PLAN_ITEMS).flatMap((todo, index) => {
        const content = isRecord(todo) ? readText(todo.content) : null;
        return content === null
          ? []
          : [
              {
                id: String(index),
                content,
                activeForm: readText(todo.activeForm),
                status: readStatus(todo.status) ?? 'pending',
              },
            ];
      }),
      'todo',
    );
  }

  /**
   * @param {Record<string, unknown>} input
   * @param {{text: string, structured: unknown}} result
   */
  function applyTaskCreate(input, { text, structured }) {
    const subject = readText(input.subject);
    const items = state.source === 'task' ? state.items : [];
    if (subject === null || items.length >= MAX_PLAN_ITEMS) {
      return;
    }
    created += 1;
    const task = isRecord(structured) && isRecord(structured.task) ? structured.task : null;
    const taskId = readId(task?.id) ?? TASK_CREATED_RE.exec(text)?.[1] ?? String(created);
    replace(
      [
        ...items.filter((item) => item.id !== taskId),
        { id: taskId, content: subject, activeForm: readText(input.activeForm), status: 'pending' },
      ],
      'task',
    );
  }

  /** @param {Record<string, unknown>} input */
  function applyTaskUpdate(input) {
    const taskId = readId(input.taskId);
    if (state.source !== 'task' || taskId === null) {
      return;
    }
    if (input.status === 'deleted') {
      replace(state.items.filter((item) => item.id !== taskId));
      return;
    }
    replace(
      state.items.map((item) =>
        item.id === taskId
          ? {
              ...item,
              content: readText(input.subject) ?? item.content,
              activeForm: readText(input.activeForm) ?? item.activeForm,
              status: readStatus(input.status) ?? item.status,
            }
          : item,
      ),
    );
  }

  /** @param {unknown} structured */
  function applyTaskList(structured) {
    const tasks = isRecord(structured) && Array.isArray(structured.tasks) ? structured.tasks : null;
    if (tasks === null) {
      return;
    }
    const known = new Map(state.items.map((item) => [item.id, item]));
    replace(
      tasks.slice(0, MAX_PLAN_ITEMS).flatMap((task) => {
        const taskId = isRecord(task) ? readId(task.id) : null;
        const content = isRecord(task) ? readText(task.subject) : null;
        return taskId === null || content === null
          ? []
          : [
              {
                id: taskId,
                content,
                activeForm: known.get(taskId)?.activeForm ?? null,
                status: readStatus(task.status) ?? 'pending',
              },
            ];
      }),
      'task',
    );
  }

  return {
    /** @returns {PlanState} */
    state: () => state,

    /**
     * @param {{toolUseId: string, name: string, input: unknown}} call
     */
    use({ toolUseId, name, input }) {
      if (!TRACKED_TOOLS.has(name) || typeof toolUseId !== 'string') {
        return;
      }
      if (open.size >= MAX_OPEN_CALLS) {
        open.delete(/** @type {string} */ (open.keys().next().value));
      }
      open.set(toolUseId, { name, input: isRecord(input) ? input : {} });
    },

    /**
     * @param {{toolUseId: string, isError: boolean, text: string, structured: unknown}} result
     * @returns {PlanItem[] | null} the new items, or null when the plan did not change
     */
    finish({ toolUseId, isError, text, structured }) {
      const call = open.get(toolUseId);
      open.delete(toolUseId);
      const failed = isError || (isRecord(structured) && structured.success === false);
      if (!call || failed) {
        return null;
      }
      if (call.name === 'TodoWrite') {
        applyTodoWrite(call.input);
      } else if (call.name === 'TaskCreate') {
        applyTaskCreate(call.input, { text, structured });
      } else if (call.name === 'TaskUpdate') {
        applyTaskUpdate(call.input);
      } else {
        applyTaskList(structured);
      }
      const json = JSON.stringify(state.items);
      if (json === published) {
        return null;
      }
      published = json;
      return state.items;
    },
  };
}
