import { TOAST_MS, UNDO_MS } from '../constants.js';
import { createTimer } from './timer.js';

/** @typedef {import('./store.js').Action} Action */

/**
 * @template Handle
 * @param {object} deps
 * @param {(action: Action) => void} deps.dispatch
 * @param {import('./timer.js').Timers<Handle>} deps.timers
 * @returns {(message: string, offer?: {undoId?: string, forceId?: string}) => void} shows the message for a while; the offer is a session the toast offers to unarchive or to archive anyway, which keeps it longer
 */
export function createToaster({ dispatch, timers }) {
  const timer = createTimer(timers);

  return (message, offer = {}) => {
    dispatch({ type: 'ui/toast', message, ...offer });
    const lasting = offer.undoId !== undefined || offer.forceId !== undefined;
    timer.start(() => dispatch({ type: 'ui/toast', message: null }), lasting ? UNDO_MS : TOAST_MS);
  };
}
