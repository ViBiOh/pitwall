import { ICON_SMALL } from '../constants.js';
import { DELETE_WARNING } from '../lib/cleanup.js';
import { revealInvisible } from '../lib/format.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { createBusy, createTicket } from './guards.js';
import { createDialog } from './overlay.js';

/** @typedef {import('../lib/state.js').Dialog} Dialog */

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
  const dialog = createDialog({
    name: 'delete',
    className: 'confirm',
    tag: 'form',
    role: 'alertdialog',
    describedBy: 'delete-warning',
    title: 'Delete this session?',
    kind: 'delete',
    closeButton: false,
    onClose: onCancel,
    fallbackFocus,
    children: [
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
    ],
    onOpen: open,
  });
  const busy = createBusy({ form: dialog.panel, submit: confirm });
  const ticket = createTicket();

  let sessionId = '';
  let force = false;

  /** @param {Extract<Dialog, {kind: 'delete'}>} shown */
  function open(shown) {
    ticket.cancel();
    sessionId = shown.id;
    busy.end();
    force = false;
    confirm.textContent = 'Delete';
    error.hidden = true;
    setChildren(title, revealInvisible(shown.title));
    setChildren(
      project,
      icon('folder', ICON_SMALL),
      make('span', null, revealInvisible(shown.cwd)),
    );
    cancel.focus();
  }

  dialog.panel.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy.active) {
      return;
    }
    busy.begin();
    error.hidden = true;
    const mine = ticket.begin();
    const complaint = await onConfirm(sessionId, force);
    if (ticket.isStale(mine)) {
      return;
    }
    busy.end();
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
    el: dialog.el,
    /** @param {Dialog|null} shown */
    update(shown) {
      dialog.sync(shown);
    },
  };
}
