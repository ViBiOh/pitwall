import { ICON_SMALL } from '../constants.js';
import { DELETE_WARNING } from '../lib/cleanup.js';
import { revealInvisible } from '../lib/format.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { closeOnBackdrop, trapTab } from './trap.js';

/** @typedef {import('../lib/store.js').Dialog} Dialog */

/**
 * @param {object} deps
 * @param {() => void} deps.onCancel
 * @param {(sessionId: string, force: boolean) => Promise<{recent: boolean, message: string}|null>} deps.onConfirm the server's complaint, or null once deleted; recent when the session was active in the last two minutes
 * @param {() => void} deps.fallbackFocus takes focus when the control that opened the dialog is gone
 */
export function createDeleteDialog({ onCancel, onConfirm, fallbackFocus }) {
  const title = make('p', { class: 'confirm-title' });
  const project = make('p', { class: 'confirm-project' });
  const error = make('p', { class: 'dialog-error', role: 'alert', hidden: true });
  const cancel = make('button', { type: 'button', class: 'secondary' }, 'Cancel');
  const confirm = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'submit', class: 'danger' }, 'Delete')
  );
  const [lead, command, tail] = DELETE_WARNING;
  const form = make(
    'form',
    {
      class: 'dialog confirm',
      role: 'alertdialog',
      'aria-modal': 'true',
      'aria-labelledby': 'delete-heading',
      'aria-describedby': 'delete-warning',
    },
    make(
      'div',
      { class: 'dialog-head' },
      make('h2', { id: 'delete-heading' }, 'Delete this session?'),
    ),
    make('div', { class: 'confirm-subject' }, title, project),
    make(
      'p',
      { id: 'delete-warning', class: 'confirm-warning' },
      lead,
      make('code', null, command),
      tail,
    ),
    error,
    make('div', { class: 'dialog-actions' }, cancel, confirm),
  );
  const root = make('div', { class: 'overlay', hidden: true }, form);

  let sessionId = '';
  let opener = /** @type {Element|null} */ (null);
  let busy = false;
  let force = false;

  /** @param {Extract<Dialog, {kind: 'delete'}>} dialog */
  function open(dialog) {
    opener = document.activeElement;
    sessionId = dialog.id;
    busy = false;
    force = false;
    confirm.disabled = false;
    confirm.textContent = 'Delete';
    error.hidden = true;
    setChildren(title, revealInvisible(dialog.title));
    setChildren(
      project,
      icon('folder', ICON_SMALL),
      make('span', null, revealInvisible(dialog.cwd)),
    );
    cancel.focus();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    busy = true;
    confirm.disabled = true;
    error.hidden = true;
    form.setAttribute('aria-busy', 'true');
    const complaint = await onConfirm(sessionId, force);
    busy = false;
    confirm.disabled = false;
    form.removeAttribute('aria-busy');
    if (complaint !== null) {
      force = complaint.recent;
      confirm.textContent = force ? 'Delete anyway' : 'Delete';
      error.hidden = false;
      error.textContent = complaint.message;
      cancel.focus();
    }
  });
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      trapTab(form, event);
    }
  });
  cancel.addEventListener('click', () => onCancel());
  closeOnBackdrop(root, onCancel);

  return {
    el: root,
    /** @param {Dialog|null} dialog */
    update(dialog) {
      const wasHidden = root.hidden;
      root.hidden = dialog?.kind !== 'delete';
      if (dialog?.kind === 'delete' && wasHidden) {
        open(dialog);
      } else if (root.hidden && !wasHidden) {
        if (opener instanceof HTMLElement && opener.isConnected) {
          opener.focus();
        } else {
          fallbackFocus();
        }
      }
    },
  };
}
