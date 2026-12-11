import { ICON_SMALL } from '../constants.js';
import { make } from './dom.js';
import { icon } from './icons.js';

/**
 * @param {object} deps
 * @param {() => void} deps.onStart
 * @param {(title: string) => Promise<string|null>} deps.onSave the server's complaint, else null once saved
 * @param {() => void} deps.onCancel
 */
export function createTitleEditor({ onStart, onSave, onCancel }) {
  const heading = make('h1', { class: 'topbar-title' });
  const start = make(
    'button',
    {
      type: 'button',
      class: 'icon-button small rename-button',
      'aria-label': 'Rename session',
      title: 'Rename session',
      hidden: true,
      on: { click: () => onStart() },
    },
    icon('edit', ICON_SMALL),
  );
  const input = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'text',
      class: 'title-input',
      'aria-label': 'Session title',
      autocomplete: 'off',
      spellcheck: false,
    })
  );
  const error = make('p', { class: 'dialog-error title-error', role: 'alert', hidden: true });
  const form = make('form', { class: 'title-form', hidden: true }, input, error);
  const root = make('div', { class: 'topbar-title-row' }, heading, start, form);

  let editing = false;
  let saving = false;
  let current = '';

  /** @param {string} message */
  function complain(message) {
    error.textContent = message;
    error.hidden = false;
  }

  async function save() {
    const title = input.value.trim();
    if (title === '') {
      complain('The title cannot be blank.');
      return;
    }
    if (title === current) {
      onCancel();
      return;
    }
    saving = true;
    const complaint = await onSave(title);
    saving = false;
    if (complaint !== null && editing) {
      complain(complaint);
      input.focus();
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!saving) {
      void save();
    }
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  });
  input.addEventListener('blur', () => {
    // Switching windows blurs the field too, and the typed title must survive coming back
    if (editing && !saving && document.hasFocus()) {
      onCancel();
    }
  });

  return {
    el: root,
    /**
     * @param {{shown: string, title: string, canRename: boolean, editing: boolean, maxChars: number}} view
     *   shown is the heading as displayed, title the raw one the input starts from
     */
    update({ shown, title, canRename, editing: next, maxChars }) {
      heading.textContent = shown;
      current = title;
      start.hidden = !canRename || next;
      const wasEditing = editing;
      editing = canRename && next;
      if (editing && !wasEditing) {
        input.value = title;
        input.maxLength = maxChars;
        error.hidden = true;
        heading.hidden = true;
        form.hidden = false;
        input.focus();
        input.select();
      } else if (!editing && wasEditing) {
        const hadFocus = form.contains(document.activeElement);
        form.hidden = true;
        heading.hidden = false;
        if (hadFocus && !start.hidden) {
          start.focus();
        }
      }
    },
  };
}
