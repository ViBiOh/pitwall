/** @typedef {'ok'|'warn'|'danger'|'running'} Tone the colours styles.css gives `tone-<name>` */

/** @type {Record<import('../../../protocol.js').SessionStatus|'readonly', Tone|null>} */
export const STATUS_TONES = {
  idle: null,
  readonly: null,
  running: 'running',
  awaiting: 'warn',
  background: null,
  failed: 'danger',
};

/** @type {Record<import('./projects.js').DotKind, Tone>} */
export const DOT_TONES = {
  awaiting: 'warn',
  failed: 'danger',
  running: 'running',
  background: 'running',
  unread: 'ok',
};

/** @type {Record<import('./state.js').AppState['connection'], Tone>} */
export const CONNECTION_TONES = {
  open: 'ok',
  connecting: 'warn',
  reconnecting: 'warn',
  unauthorized: 'danger',
  refused: 'danger',
};

/** @type {Record<'running'|'awaiting'|'background'|'done'|'error'|'denied', Tone|null>} */
export const TOOL_STATUS_TONES = {
  running: 'running',
  awaiting: 'warn',
  background: 'running',
  done: 'ok',
  error: 'danger',
  denied: null,
};

/**
 * @param {string} base the classes of the element
 * @param {Tone|null} tone
 * @returns {string} the classes with the tone one added, when there is a tone
 */
export function withTone(base, tone) {
  return tone === null ? base : `${base} tone-${tone}`;
}
