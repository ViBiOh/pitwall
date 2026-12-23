import { CLOCK_PAD_DIGITS } from '../constants.js';

/** @typedef {import('../../../protocol.js').TraceEntry} TraceEntry */
/** @typedef {import('../../../protocol.js').TraceKind} TraceKind */
/** @typedef {{kinds: ReadonlySet<TraceKind>, text: string}} TraceFilter */

/** @type {TraceKind[]} */
export const TRACE_KINDS = ['sdk', 'tool', 'hook', 'stderr', 'error'];

/**
 * @param {TraceEntry[]} entries
 * @param {TraceEntry[]} incoming
 * @param {number} max
 * @returns {TraceEntry[]} the newest `max` entries; entries already seen are skipped
 */
export function appendTrace(entries, incoming, max) {
  const last = entries.at(-1)?.seq ?? 0;
  const fresh = incoming.filter((entry) => entry.seq > last);
  if (fresh.length === 0) {
    return entries;
  }
  const merged = [...entries, ...fresh];
  return merged.length > max ? merged.slice(-max) : merged;
}

/**
 * @param {TraceEntry[]} entries
 * @param {TraceFilter} filter no kind selected means every kind
 * @returns {TraceEntry[]}
 */
export function filterTrace(entries, { kinds, text }) {
  const needle = text.trim().toLowerCase();
  if (kinds.size === 0 && needle === '') {
    return entries;
  }
  return entries.filter(
    (entry) =>
      (kinds.size === 0 || kinds.has(entry.kind)) &&
      (needle === '' ||
        `${entry.kind} ${entry.title} ${entry.detail ?? ''}`.toLowerCase().includes(needle)),
  );
}

/**
 * @param {TraceEntry[]} entries
 * @returns {Record<TraceKind, number>}
 */
export function countKinds(entries) {
  const counts = /** @type {Record<TraceKind, number>} */ (
    Object.fromEntries(TRACE_KINDS.map((kind) => [kind, 0]))
  );
  for (const entry of entries) {
    counts[entry.kind] += 1;
  }
  return counts;
}

/**
 * @param {number} timestamp
 * @returns {string} local time as HH:MM:SS
 */
export function clockTime(timestamp) {
  const date = new Date(timestamp);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(CLOCK_PAD_DIGITS, '0'))
    .join(':');
}

/**
 * @param {TraceEntry} entry
 * @returns {string} what copying a row puts on the clipboard
 */
export function traceLine(entry) {
  const detail = entry.detail === null ? '' : ` ${entry.detail}`;
  return `${clockTime(entry.ts)} ${entry.kind} ${entry.title}${detail}`;
}
