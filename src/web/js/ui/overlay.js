import { ICON_LARGE } from '../constants.js';
import { iconButton } from './buttons.js';
import { make } from './dom.js';
import { KEYS } from './platform.js';
import { closeOnBackdrop, trapTab } from './trap.js';

/** @typedef {import('../lib/state.js').Dialog} Dialog */

/**
 * @param {object} [options]
 * @param {string} [options.className] a hook besides `error-text`
 * @param {string} [options.text] shown from the start; the line is hidden without it
 * @returns {HTMLElement} an alert that tells what went wrong
 */
export function errorLine({ className, text } = {}) {
  return make(
    'p',
    {
      class: className === undefined ? 'error-text' : `error-text ${className}`,
      role: 'alert',
      hidden: text === undefined,
    },
    text,
  );
}

/**
 * The error line of a form dialog and its Cancel and submit buttons, which the dialog places.
 * @param {object} deps
 * @param {string} deps.submitLabel
 * @param {'primary'|'danger'} deps.submitVariant
 * @returns {{error: HTMLElement, actions: HTMLElement, cancel: HTMLButtonElement, submit: HTMLButtonElement}}
 */
export function dialogFooter({ submitLabel, submitVariant }) {
  const error = errorLine();
  const cancel = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'button', class: 'secondary' }, 'Cancel')
  );
  const submit = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'submit', class: submitVariant }, submitLabel)
  );
  return {
    error,
    actions: make('div', { class: 'dialog-actions' }, cancel, submit),
    cancel,
    submit,
  };
}

/**
 * @param {object} deps
 * @param {string} deps.id id of the heading, for `aria-labelledby`
 * @param {string} [deps.title] heading text, for a dialog that sets it later
 * @param {(() => void)|null} deps.onClose null for a dialog without a close button
 * @param {number} deps.size icon size of the close button
 */
function dialogHead({ id, title, onClose, size }) {
  const heading = make('h2', { id }, title);
  const closeButton =
    onClose === null
      ? null
      : iconButton({
          icon: 'x',
          size,
          label: 'Close',
          shortcut: KEYS.escape,
          onClick: () => onClose(),
        });
  return { el: make('div', { class: 'dialog-head' }, heading, closeButton), heading, closeButton };
}

/**
 * A modal dialog: the panel with its heading and ARIA contract (the heading id and
 * `aria-labelledby` are generated together), inside an overlay that closes on its backdrop.
 * @template {Dialog['kind']} [K=never]
 * @param {object} deps
 * @param {string} deps.name prefix of the heading id
 * @param {string} [deps.title] heading text, for a dialog that sets it later
 * @param {string} [deps.className] classes of the panel besides `dialog`
 * @param {'div'|'form'} [deps.tag]
 * @param {'dialog'|'alertdialog'} [deps.role]
 * @param {string} [deps.describedBy] id of the text that describes the dialog
 * @param {() => void} deps.onClose asked by the close button and the backdrop
 * @param {boolean} [deps.closeButton] false for a dialog that leaves through its own buttons
 * @param {number} [deps.size] icon size of the close button
 * @param {import('./dom.js').Child[]} deps.children what follows the heading
 * @param {() => void} [deps.fallbackFocus]
 * @param {() => boolean} [deps.keepFocus]
 * @param {K} [deps.kind] the `Dialog` kind this one shows, for `sync`
 * @param {(dialog: Extract<Dialog, {kind: K}>) => void} [deps.onOpen] called by `sync` when its kind opens
 * @param {() => void} [deps.onHide] called by `sync` when it closes
 */
export function createDialog({
  name,
  title,
  className,
  tag = 'div',
  role = 'dialog',
  describedBy,
  onClose,
  closeButton = true,
  size = ICON_LARGE,
  children,
  fallbackFocus,
  keepFocus,
  kind,
  onOpen,
  onHide,
}) {
  const head = dialogHead({
    id: `${name}-heading`,
    title,
    onClose: closeButton ? onClose : null,
    size,
  });
  const panel = make(
    tag,
    {
      class: className === undefined ? 'dialog surface' : `dialog surface ${className}`,
      role,
      'aria-modal': 'true',
      'aria-labelledby': `${name}-heading`,
      'aria-describedby': describedBy,
    },
    head.el,
    children,
  );
  const overlay = createOverlay({ panel, onClose, fallbackFocus, keepFocus });
  return {
    el: overlay.el,
    panel,
    heading: head.heading,
    closeButton: head.closeButton,
    toggle: overlay.toggle,
    /**
     * @param {Dialog|null} dialog the dialog the page shows
     * @returns {'opened'|'closed'|null}
     */
    sync(dialog) {
      const change = overlay.toggle(dialog?.kind === kind);
      if (change === 'opened' && dialog?.kind === kind) {
        onOpen?.(/** @type {Extract<Dialog, {kind: K}>} */ (dialog));
      } else if (change === 'closed') {
        onHide?.();
      }
      return change;
    },
  };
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
