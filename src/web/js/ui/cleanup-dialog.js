import { ICON_LARGE } from '../constants.js';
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
import { icon } from './icons.js';
import { closeOnBackdrop, trapTab } from './trap.js';

/** @typedef {import('../lib/store.js').Dialog} Dialog */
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
  const closeButton = make(
    'button',
    { type: 'button', class: 'icon-button', 'aria-label': 'Close' },
    icon('x', ICON_LARGE),
  );
  const form = make(
    'form',
    {
      class: 'dialog cleanup',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'cleanup-heading',
    },
    make(
      'div',
      { class: 'dialog-head' },
      make('h2', { id: 'cleanup-heading' }, 'Clean up'),
      closeButton,
    ),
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
  );
  const root = make('div', { class: 'overlay', hidden: true }, form);

  /** @type {string|null} */
  let cwd = null;
  /** @type {CleanupForm} */
  let values = initialForm(null);
  /** @type {Preview} */
  let preview = { status: 'loading' };
  let typed = '';
  let busy = false;
  let ticket = 0;
  let cap = Infinity;
  let opener = /** @type {Element|null} */ (null);

  function render() {
    const typing = needsTyping(preview, values.action);
    scope.value = values.scope;
    age.value = String(values.days);
    archiveRadio.checked = values.action === 'archive';
    deleteRadio.checked = values.action === 'delete';
    includeRow.hidden = values.action !== 'delete';
    includeInput.disabled = includeRow.hidden;
    includeInput.checked = values.includeArchived;
    count.textContent = previewText(preview, values.action, cap);
    count.className = preview.status === 'error' ? 'cleanup-count is-error' : 'cleanup-count';
    typingRow.hidden = !typing;
    typingInput.disabled = !typing;
    prompt.textContent = preview.status === 'ready' ? typingPrompt(preview.count) : '';
    confirm.textContent = confirmLabel(preview, values.action, cap);
    confirm.className = values.action === 'delete' ? 'danger' : 'primary';
    confirm.disabled = busy || !canConfirm({ preview, action: values.action, typed });
  }

  async function refresh() {
    ticket += 1;
    const mine = ticket;
    preview = { status: 'loading' };
    render();
    const result = await onPreview(cleanupBody(values, cwd, true));
    if (mine !== ticket) {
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
    if (busy) {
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
    opener = document.activeElement;
    cwd = directory;
    values = initialForm(directory);
    typed = '';
    typingInput.value = '';
    busy = false;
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
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !canConfirm({ preview, action: values.action, typed })) {
      return;
    }
    busy = true;
    error.hidden = true;
    form.setAttribute('aria-busy', 'true');
    render();
    const complaint = await onRun(cleanupBody(values, cwd, false));
    busy = false;
    form.removeAttribute('aria-busy');
    if (complaint !== null) {
      error.hidden = false;
      error.textContent = complaint;
    }
    render();
  });
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      trapTab(form, event);
    }
  });
  cancel.addEventListener('click', () => onCancel());
  closeButton.addEventListener('click', () => onCancel());
  closeOnBackdrop(root, onCancel);

  return {
    el: root,
    /**
     * @param {Dialog|null} dialog
     * @param {number} maxSessions most sessions one cleanup acts on
     */
    update(dialog, maxSessions) {
      cap = maxSessions;
      const wasHidden = root.hidden;
      root.hidden = dialog?.kind !== 'cleanup';
      if (dialog?.kind === 'cleanup' && wasHidden) {
        open(dialog.cwd);
      } else if (root.hidden && !wasHidden) {
        ticket += 1;
        if (opener instanceof HTMLElement) {
          opener.focus();
        }
      }
    },
  };
}
