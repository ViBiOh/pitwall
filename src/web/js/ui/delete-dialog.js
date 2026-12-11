import { ICON_SMALL } from '../constants.js';
import { DELETE_WARNING } from '../lib/cleanup.js';
import { revealInvisible } from '../lib/format.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { createOverlay } from './overlay.js';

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
  const overlay = createOverlay({ panel: form, onClose: onCancel, fallbackFocus });

  let sessionId = '';
  let busy = false;
  let force = false;
  let ticket = 0;

  /** @param {Extract<Dialog, {kind: 'delete'}>} dialog */
  function open(dialog) {
    ticket += 1;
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
    const mine = ticket;
    const complaint = await onConfirm(sessionId, force);
    if (mine !== ticket) {
      return;
    }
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
  cancel.addEventListener('click', () => onCancel());

  return {
    el: overlay.el,
    /** @param {Dialog|null} dialog */
    update(dialog) {
      const change = overlay.toggle(dialog?.kind === 'delete');
      if (change === 'opened' && dialog?.kind === 'delete') {
        open(dialog);
      }
    },
  };
}
