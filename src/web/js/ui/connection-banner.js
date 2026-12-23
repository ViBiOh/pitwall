import { CONNECTION_LABELS } from '../lib/format.js';
import { make } from './dom.js';

/** @typedef {import('../lib/state.js').AppState} AppState */

const MESSAGES = {
  outdated: 'This page is out of date: the server was updated. Reload to continue.',
  refused: CONNECTION_LABELS.refused.long,
};

/**
 * @param {AppState} state
 * @returns {'outdated'|'refused'|null}
 */
function problemOf(state) {
  if (state.outdated) {
    return 'outdated';
  }
  return state.connection === 'refused' ? 'refused' : null;
}

/**
 * @param {object} deps
 * @param {() => void} deps.onRetry
 * @param {() => void} deps.onReload
 */
export function createConnectionBanner({ onRetry, onReload }) {
  const message = make('span');
  const retry = make('button', { type: 'button', class: 'secondary small' }, 'Try again');
  const reload = make('button', { type: 'button', class: 'secondary small' }, 'Reload');
  retry.addEventListener('click', () => onRetry());
  reload.addEventListener('click', () => onReload());
  const banner = make(
    'div',
    { class: 'connection-banner tone-warn', role: 'alert', hidden: true },
    message,
    retry,
    reload,
  );
  /** @type {string|null} */
  let shown = null;
  return {
    el: banner,
    /** @param {AppState} state */
    update(state) {
      const problem = problemOf(state);
      banner.hidden = problem === null;
      if (problem === shown) {
        return;
      }
      shown = problem;
      if (problem !== null) {
        message.textContent = MESSAGES[problem];
      }
      retry.hidden = problem !== 'refused';
      reload.hidden = problem !== 'outdated';
    },
  };
}
