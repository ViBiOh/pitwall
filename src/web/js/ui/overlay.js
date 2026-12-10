import { ICON_LARGE } from '../constants.js';
import { make } from './dom.js';
import { icon } from './icons.js';
import { KEYS, withShortcut } from './platform.js';
import { closeOnBackdrop, trapTab } from './trap.js';

/**
 * @param {object} deps
 * @param {string} [deps.title] heading text, for a dialog that sets it later
 * @param {string} [deps.id] id of the heading, for `aria-labelledby`
 * @param {() => void} deps.onClose
 * @param {number} [deps.size] icon size of the close button
 */
export function dialogHead({ title, id, onClose, size = ICON_LARGE }) {
  const heading = make('h2', id === undefined ? null : { id }, title);
  const closeButton = make(
    'button',
    {
      type: 'button',
      class: 'icon-button',
      'aria-label': 'Close',
      ...withShortcut('Close', KEYS.escape),
      on: { click: () => onClose() },
    },
    icon('x', size),
  );
  return { el: make('div', { class: 'dialog-head' }, heading, closeButton), heading, closeButton };
}

/**
 * Wraps a dialog in a backdrop that closes it, keeps Tab inside it and gives the focus back to
 * the control that was focused when it opened.
 * @param {object} deps
 * @param {HTMLElement} deps.panel the dialog itself
 * @param {() => void} deps.onClose asked by a click on the backdrop
 * @param {() => void} [deps.fallbackFocus] takes the focus when that control is gone
 * @param {() => boolean} [deps.keepFocus] true when something else has already moved the focus on closing
 */
export function createOverlay({ panel, onClose, fallbackFocus, keepFocus }) {
  const root = make('div', { class: 'overlay', hidden: true }, panel);
  let opener = /** @type {Element|null} */ (null);

  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      trapTab(panel, event);
    }
  });
  closeOnBackdrop(root, onClose);

  return {
    el: root,
    /**
     * @param {boolean} visible
     * @returns {'opened'|'closed'|null} what changed, after the opener is kept or the focus given back
     */
    toggle(visible) {
      const wasHidden = root.hidden === true;
      root.hidden = !visible;
      if (visible && wasHidden) {
        opener = document.activeElement;
        return 'opened';
      }
      if (!visible && !wasHidden) {
        if (keepFocus?.() !== true) {
          if (opener instanceof HTMLElement && opener.isConnected) {
            opener.focus();
          } else {
            fallbackFocus?.();
          }
        }
        return 'closed';
      }
      return null;
    },
  };
}
