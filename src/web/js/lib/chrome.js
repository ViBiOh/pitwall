import { revealInvisible } from './format.js';

/** @typedef {'idle'|'busy'|'alert'} ChromeIcon */

/**
 * Tab title and favicon: needing you wins over busy, busy over idle.
 * @param {object} input
 * @param {number} input.attention sessions that need the user
 * @param {number} input.busy sessions running a turn or holding background work
 * @param {string} input.name server label
 * @param {string|null} input.sessionTitle
 * @returns {{title: string, icon: ChromeIcon}}
 */
export function chromeOf({ attention, busy, name, sessionTitle }) {
  let prefix = '';
  /** @type {ChromeIcon} */
  let icon = 'idle';
  if (attention > 0) {
    prefix = `(${attention}) `;
    icon = 'alert';
  } else if (busy > 0) {
    prefix = '● ';
    icon = 'busy';
  }
  const label = revealInvisible(name);
  const title = sessionTitle ? `${label} · ${revealInvisible(sessionTitle)}` : label;
  return { title: `${prefix}${title}`, icon };
}
