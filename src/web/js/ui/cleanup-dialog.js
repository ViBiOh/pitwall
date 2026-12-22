import {
  agePresets,
  canConfirm,
  cleanupBody,
  confirmLabel,
  initialForm,
  needsTyping,
  previewText,
  typingPrompt,
} from '../lib/cleanup.js';
import { revealInvisible } from '../lib/format.js';
import { projectName } from '../lib/projects.js';
import { make, setChildren } from './dom.js';
import { createBusy, createTicket } from './guards.js';
import { createDialog } from './overlay.js';

/** @typedef {import('../lib/state.js').Dialog} Dialog */
/** @typedef {import('../lib/cleanup.js').CleanupForm} CleanupForm */
/** @typedef {import('../lib/cleanup.js').Preview} Preview */
/** @typedef {import('../../../protocol.js').CleanupBody} CleanupBody */

/**
 * @param {object} deps
 * @param {() => void} deps.onCancel
 * @param {(body: CleanupBody) => Promise<{count: number}|{error: string}>} deps.onPreview counts what a dry run would touch
 * @param {(body: CleanupBody) => Promise<string|null>} deps.onRun the server's complaint, or null once done
 */
export function createCleanupDialog({ onCancel, onPreview, onRun }) {
  const scope = /** @type {HTMLSelectElement} */ (
    make('select', { id: 'cleanup-scope', name: 'scope' })
  );
  const age = /** @type {HTMLSelectElement} */ (
    make(
      'select',
      { id: 'cleanup-age', name: 'age' },
      agePresets().map((preset) => make('option', { value: String(preset.days) }, preset.label)),
    )
  );
  /** @param {string} value */
  const radio = (value) =>
    /** @type {HTMLInputElement} */ (
      make('input', { type: 'radio', name: 'cleanup-action', value })
    );
  const archiveRadio = radio('archive');
  const deleteRadio = radio('delete');
  const includeInput = /** @type {HTMLInputElement} */ (
    make('input', { type: 'checkbox', name: 'include-archived' })
  );
  const includeRow = make('label', { class: 'check-row' }, includeInput, 'Include archived');
  const count = make('p', { class: 'cleanup-count', role: 'status', 'aria-live': 'polite' });
  const prompt = make('span', null);
  const typingInput = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'text',
      class: 'path-input',
      name: 'confirmation',
      autocomplete: 'off',
      spellcheck: false,
    })
  );
  const typingRow = make('label', { class: 'field-label', hidden: true }, prompt, typingInput);
  const error = make('p', { class: 'dialog-error', role: 'alert', hidden: true });
  const cancel = make('button', { type: 'button', class: 'secondary' }, 'Cancel');
  const confirm = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'submit', class: 'primary' }, 'Archive')
  );
  const dialog = createDialog({
    name: 'cleanup',
    className: 'cleanup',
    tag: 'form',
    title: 'Clean up',
    kind: 'cleanup',
    onClose: onCancel,
    children: [
      make('label', { class: 'field-label', for: 'cleanup-scope' }, 'Sessions in'),
      scope,
      make('label', { class: 'field-label', for: 'cleanup-age' }, 'Last active'),
      age,
      make(
        'div',
        { class: 'segmented', role: 'radiogroup', 'aria-label': 'Action' },
        make('label', { class: 'segment' }, archiveRadio, make('span', null, 'Archive')),
        make(
          'label',
          { class: 'segment segment-danger' },
          deleteRadio,
          make('span', null, 'Delete permanently'),
        ),
      ),
      includeRow,
      count,
      typingRow,
      error,
      make('div', { class: 'dialog-actions' }, cancel, confirm),
    ],
    onOpen: (shown) => open(shown.cwd),
    onHide: () => ticket.cancel(),
  });
  const busy = createBusy({ form: dialog.panel, submit: confirm });
  const ticket = createTicket();

  /** @type {string|null} */
  let cwd = null;
  /** @type {CleanupForm} */
  let values = initialForm(null);
  /** @type {Preview} */
  let preview = { status: 'loading' };
  let typed = '';
  let cap = Infinity;

  function render() {
    const typing = needsTyping(preview, values.action);
    scope.value = values.scope;
    age.value = String(values.days);
    archiveRadio.checked = values.action === 'archive';
    deleteRadio.checked = values.action === 'delete';
    includeRow.hidden = values.action !== 'delete';
    includeInput.disabled = includeRow.hidden;
    includeInput.checked = values.includeArchived;
    const summary = previewText(preview, values.action, cap);
    if (count.textContent !== summary) {
      count.textContent = summary;
    }
    count.className = preview.status === 'error' ? 'cleanup-count is-error' : 'cleanup-count';
    typingRow.hidden = !typing;
    typingInput.disabled = !typing;
    prompt.textContent = preview.status === 'ready' ? typingPrompt(preview.count) : '';
    confirm.textContent = confirmLabel(preview, values.action, cap);
    confirm.className = values.action === 'delete' ? 'danger' : 'primary';
    confirm.disabled = busy.active || !canConfirm({ preview, action: values.action, typed });
  }

  async function refresh() {
    const mine = ticket.begin();
    preview = { status: 'loading' };
    render();
    const result = await onPreview(cleanupBody(values, cwd, true));
    if (ticket.isStale(mine)) {
      return;
    }
    preview =
      'error' in result
        ? { status: 'error', message: result.error }
        : { status: 'ready', count: result.count };
    render();
  }

  /** @param {Partial<CleanupForm>} patch */
  function change(patch) {
    if (busy.active) {
      return;
    }
    values = { ...values, ...patch };
    typed = '';
    typingInput.value = '';
    error.hidden = true;
    refresh();
  }

  /** @param {string|null} directory */
  function open(directory) {
    cwd = directory;
    values = initialForm(directory);
    typed = '';
    typingInput.value = '';
    busy.end();
    error.hidden = true;
    setChildren(
      scope,
      directory === null
        ? null
        : make(
            'option',
            { value: 'project' },
            `This project (${revealInvisible(projectName(directory))})`,
          ),
      make('option', { value: 'all' }, 'All projects'),
    );
    scope.disabled = directory === null;
    refresh();
    (directory === null ? age : scope).focus();
  }

  scope.addEventListener('change', () =>
    change({ scope: scope.value === 'all' ? 'all' : 'project' }),
  );
  age.addEventListener('change', () => change({ days: Number(age.value) }));
  archiveRadio.addEventListener('change', () => change({ action: 'archive' }));
  deleteRadio.addEventListener('change', () => change({ action: 'delete' }));
  includeInput.addEventListener('change', () => change({ includeArchived: includeInput.checked }));
  typingInput.addEventListener('input', () => {
    typed = typingInput.value;
    render();
  });
  dialog.panel.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy.active || !canConfirm({ preview, action: values.action, typed })) {
      return;
    }
    busy.begin();
    error.hidden = true;
    render();
    const complaint = await onRun(cleanupBody(values, cwd, false));
    busy.end();
    if (complaint !== null) {
      error.hidden = false;
      error.textContent = complaint;
    }
    render();
  });
  cancel.addEventListener('click', () => onCancel());

  return {
    el: dialog.el,
    /**
     * @param {Dialog|null} shown
     * @param {number} maxSessions most sessions one cleanup acts on
     */
    update(shown, maxSessions) {
      cap = maxSessions;
      dialog.sync(shown);
    },
  };
}
