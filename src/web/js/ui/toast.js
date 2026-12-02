import { make, setChildren } from './dom.js';

/**
 * @param {object} deps
 * @param {(sessionId: string) => void} deps.onUndo
 * @param {(sessionId: string) => void} deps.onForce
 */
export function createToast({ onUndo, onForce }) {
  const message = make('span', { class: 'toast-message' });
  const undo = make('button', { type: 'button', class: 'toast-action', hidden: true }, 'Undo');
  const force = make(
    'button',
    { type: 'button', class: 'toast-action', hidden: true },
    'Archive anyway',
  );
  const root = make('div', { class: 'toast', role: 'status', hidden: true }, message, undo, force);
  let undoId = /** @type {string|null} */ (null);
  let forceId = /** @type {string|null} */ (null);
  let shown = '';

  undo.addEventListener('click', () => {
    if (undoId !== null) {
      onUndo(undoId);
    }
  });
  force.addEventListener('click', () => {
    if (forceId !== null) {
      onForce(forceId);
    }
  });

  return {
    el: root,
    /** @param {{toast: string|null, undoId: string|null, forceId: string|null}} state */
    update(state) {
      root.hidden = state.toast === null;
      // The region is rewritten only for a new message, or a screen reader would read it again on every frame.
      if ((state.toast ?? '') !== shown) {
        shown = state.toast ?? '';
        setChildren(message, shown);
      }
      undo.hidden = state.undoId === null;
      force.hidden = state.forceId === null;
      undoId = state.undoId;
      forceId = state.forceId;
    },
  };
}
