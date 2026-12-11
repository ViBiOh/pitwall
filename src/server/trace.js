import { TRACE_MAX_ENTRIES, TRACE_TEXT_MAX_CHARS } from './constants.js';
import { createScrubber } from './scrub.js';

/** @typedef {import('../protocol.js').TraceEntry} TraceEntry */
/** @typedef {import('../protocol.js').TraceKind} TraceKind */
/** @typedef {{kind: TraceKind, title: string, detail: string | null}} TraceLine */

// Hook output (stdout, stderr, reasons) is whatever a script printed, often an echo of the tool
// input, so the trace keeps hook outcomes only, and only for the hooks that decide permissions.
const PERMISSION_HOOK_EVENTS = new Set(['PreToolUse', 'PermissionRequest', 'PermissionDenied']);

/** @param {string} text */
const clip = (text) =>
  text.length > TRACE_TEXT_MAX_CHARS ? `${text.slice(0, TRACE_TEXT_MAX_CHARS - 1)}…` : text;

/**
 * @param {unknown} content
 * @returns {Record<string, number>}
 */
function countBlocks(content) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const block of Array.isArray(content) ? content : []) {
    const type = typeof block?.type === 'string' ? block.type : 'unknown';
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

/** @param {Record<string, number>} counts */
const formatCounts = (counts) =>
  Object.entries(counts)
    .map(([type, count]) => `${type} x${count}`)
    .join(', ');

/**
 * @param {Record<string, any>} message
 * @returns {TraceLine | null}
 */
function describeSystem(message) {
  const subtype = typeof message.subtype === 'string' ? message.subtype : 'unknown';
  const title = `system/${subtype}`;
  if (subtype.startsWith('hook_') && !PERMISSION_HOOK_EVENTS.has(message.hook_event)) {
    return null;
  }
  switch (subtype) {
    case 'init':
      return {
        kind: 'sdk',
        title,
        detail: `model ${message.model}, mode ${message.permissionMode}, ${message.tools?.length ?? 0} tools`,
      };
    case 'hook_started':
      return {
        kind: 'hook',
        title: `${message.hook_event} ${message.hook_name}`,
        detail: 'started',
      };
    case 'hook_progress':
      return {
        kind: 'hook',
        title: `${message.hook_event} ${message.hook_name}`,
        detail: 'running',
      };
    case 'hook_response':
      return {
        kind: 'hook',
        title: `${message.hook_event} ${message.hook_name}`,
        detail: [
          message.outcome,
          message.exit_code === undefined ? '' : `exit ${message.exit_code}`,
        ]
          .filter(Boolean)
          .join(' '),
      };
    case 'permission_denied':
      return {
        kind: 'tool',
        title: String(message.tool_name ?? 'unknown'),
        detail: `denied by ${message.decision_reason_type ?? 'unknown'}`,
      };
    case 'task_started':
    case 'task_progress':
    case 'task_updated':
    case 'task_notification':
      return {
        kind: 'sdk',
        title,
        detail: [message.task_id, message.status ?? message.patch?.status]
          .filter(Boolean)
          .join(' '),
      };
    case 'api_retry':
      return { kind: 'sdk', title, detail: `attempt ${message.attempt} of ${message.max_retries}` };
    case 'session_state_changed':
      return { kind: 'sdk', title, detail: message.state };
    default:
      return { kind: 'sdk', title, detail: null };
  }
}

/**
 * Content free: counts, names and statuses, never prompt, output or tool input text.
 * stream_event and tool_progress are left out because their volume would push everything else
 * out of the ring.
 * @param {Record<string, any>} message an SDK message
 * @returns {TraceLine[]}
 */
function describeMessage(message) {
  switch (message.type) {
    case 'stream_event':
    case 'tool_progress':
      return [];
    case 'system': {
      const line = describeSystem(message);
      return line ? [line] : [];
    }
    case 'assistant':
    case 'user': {
      /** @type {Record<string, any>[]} */
      const content = Array.isArray(message.message?.content) ? message.message.content : [];
      return [
        { kind: 'sdk', title: message.type, detail: formatCounts(countBlocks(content)) || null },
        ...content
          .filter((block) => block?.type === 'tool_use' && typeof block.name === 'string')
          .map((block) => ({
            kind: /** @type {const} */ ('tool'),
            title: block.name,
            detail: 'requested',
          })),
      ];
    }
    case 'result':
      return [
        {
          kind: 'sdk',
          title: `result/${message.subtype}`,
          detail: `${message.num_turns} turns, ${message.duration_ms} ms`,
        },
      ];
    default:
      return [{ kind: 'sdk', title: String(message.type), detail: null }];
  }
}

/** @param {{now: () => number, secrets: string[]}} options secrets and anything shaped like a credential are replaced in every entry */
export function createTrace({ now, secrets }) {
  /** @type {TraceEntry[]} */
  const entries = [];
  /** @type {Set<(entry: TraceEntry) => void>} */
  const listeners = new Set();
  let lastSeq = 0;

  const scrub = createScrubber(secrets);

  return {
    /**
     * @param {TraceKind} kind
     * @param {string} title
     * @param {string | null} [detail]
     */
    add(kind, title, detail = null) {
      const entry = {
        seq: (lastSeq += 1),
        ts: now(),
        kind,
        title: clip(scrub(title)),
        detail: detail === null ? null : clip(scrub(detail)),
      };
      entries.push(entry);
      if (entries.length > TRACE_MAX_ENTRIES) {
        entries.shift();
      }
      for (const listener of listeners) {
        listener(entry);
      }
    },

    /** @param {Record<string, any>} message an SDK message */
    addMessage(message) {
      for (const line of describeMessage(message)) {
        this.add(line.kind, line.title, line.detail);
      }
    },

    all: () => [...entries],

    /** @param {(entry: TraceEntry) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
