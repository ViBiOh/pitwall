import { ICON_LARGE, ICON_SMALL } from '../constants.js';
import { MODE_HINTS, revealInvisible } from '../lib/format.js';
import { isUnlistedDirectory, pickerChoices } from '../lib/picker.js';
import { knownDirectories, newSessionCwd } from '../lib/selectors.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { createModeSelect } from './mode-select.js';
import { closeOnBackdrop, trapTab } from './trap.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../lib/picker.js').Choice} Choice */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */

/**
 * @param {object} deps
 * @param {() => void} deps.onCancel
 * @param {(path: string) => Promise<string|null>} deps.onStart the server's complaint, or null once started
 * @param {(mode: PermissionMode) => void} deps.onMode
 */
export function createPicker({ onCancel, onStart, onMode }) {
  const input = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'text',
      id: 'picker-path',
      class: 'path-input',
      name: 'directory',
      placeholder: '/path/to/directory',
      autocomplete: 'off',
      spellcheck: false,
      'aria-describedby': 'picker-note',
    })
  );
  const error = make('p', { class: 'picker-error', role: 'alert', hidden: true });
  const note = make(
    'p',
    { class: 'picker-note muted', id: 'picker-note', hidden: true },
    'Project settings and hooks in this folder will load',
  );
  const choices = make('div', { class: 'picker-choices' });
  const hint = make('p', { class: 'picker-hint muted' });
  const modeSelect = createModeSelect({
    onChange: async (mode) => {
      onMode(mode);
      return { mode };
    },
  });
  const submit = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'submit', class: 'primary' }, 'Start')
  );
  const cancel = make('button', { type: 'button', class: 'secondary' }, 'Cancel');
  const closeButton = make(
    'button',
    { type: 'button', class: 'icon-button', 'aria-label': 'Close' },
    icon('x', ICON_LARGE),
  );
  const form = make(
    'form',
    { class: 'dialog picker', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'New session' },
    make('div', { class: 'dialog-head' }, make('h2', null, 'New session'), closeButton),
    choices,
    make('label', { class: 'field-label', for: 'picker-path' }, 'Other directory'),
    input,
    note,
    error,
    make('label', { class: 'field-label' }, 'Permission mode', modeSelect.el),
    hint,
    make('div', { class: 'picker-actions' }, cancel, submit),
  );
  const root = make('div', { class: 'overlay', hidden: true }, form);

  /** @type {{favorites: Choice[], recent: Choice[]}} */
  let listed = { favorites: [], recent: [] };
  let choicesKey = '';
  let current = '';
  let opener = /** @type {Element|null} */ (null);
  let starting = false;
  let handedOff = false;

  const rows = () => Array.from(choices.querySelectorAll('button'));

  /** @param {string} message */
  function fail(message) {
    error.hidden = false;
    error.textContent = message;
    input.focus();
  }

  async function start() {
    const path = current.trim();
    if (path === '') {
      fail('Enter a directory');
      return;
    }
    if (starting) {
      return;
    }
    starting = true;
    submit.disabled = true;
    form.setAttribute('aria-busy', 'true');
    error.hidden = true;
    handedOff = true;
    const complaint = await onStart(path);
    starting = false;
    submit.disabled = false;
    form.removeAttribute('aria-busy');
    if (complaint !== null) {
      handedOff = false;
      fail(complaint);
    }
  }

  function markCurrent() {
    note.hidden = !isUnlistedDirectory(current, listed);
    for (const row of rows()) {
      if (row.dataset.path === current.trim()) {
        row.setAttribute('aria-current', 'true');
      } else {
        row.removeAttribute('aria-current');
      }
    }
  }

  /** @param {KeyboardEvent} event */
  function onKeydown(event) {
    if (event.key === 'Tab') {
      trapTab(form, event);
      return;
    }
    const stops = [...rows(), input];
    const position = stops.findIndex((stop) => stop === event.target);
    if (position === -1) {
      return;
    }
    const typing =
      event.key.length === 1 &&
      event.key !== ' ' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = position + (event.key === 'ArrowDown' ? 1 : -1);
      stops[Math.min(stops.length - 1, Math.max(0, next))].focus();
    } else if (typing && event.target !== input) {
      input.focus();
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    start();
  });
  form.addEventListener('keydown', onKeydown);
  choices.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLElement && event.target.dataset.path !== undefined) {
      current = event.target.dataset.path;
      input.value = '';
      error.hidden = true;
      markCurrent();
    }
  });
  input.addEventListener('input', () => {
    current = input.value;
    error.hidden = true;
    markCurrent();
  });
  cancel.addEventListener('click', () => onCancel());
  closeButton.addEventListener('click', () => onCancel());
  closeOnBackdrop(root, onCancel);

  /**
   * @param {string} title
   * @param {Choice[]} items
   */
  function group(title, items) {
    return items.length === 0
      ? null
      : make(
          'section',
          { class: 'picker-group' },
          make('h3', { class: 'picker-heading' }, title),
          make(
            'ul',
            { 'aria-label': title },
            items.map((item) =>
              make(
                'li',
                null,
                make(
                  'button',
                  {
                    type: 'button',
                    class: 'row-button picker-row',
                    'data-path': item.path,
                    title: item.path,
                    on: {
                      click: () => {
                        current = item.path;
                        start();
                      },
                    },
                  },
                  icon('folder', ICON_SMALL),
                  make('span', { class: 'picker-name' }, revealInvisible(item.label)),
                  item.isDefault ? make('span', { class: 'chip' }, 'default') : null,
                  make(
                    'span',
                    { class: 'picker-dir' },
                    make('span', null, revealInvisible(item.path)),
                  ),
                ),
              ),
            ),
          ),
        );
  }

  /** @param {AppState} state */
  function renderChoices(state) {
    const { info } = state;
    listed = pickerChoices({
      favorites: info?.favorites ?? [],
      defaultCwd: info?.defaultCwd ?? '',
      known: knownDirectories(state),
    });
    const key = JSON.stringify(listed);
    if (key === choicesKey) {
      return;
    }
    choicesKey = key;
    setChildren(
      choices,
      group('Favorites', listed.favorites),
      group('Recent projects', listed.recent),
    );
    markCurrent();
  }

  /** @param {AppState} state */
  function open(state) {
    opener = document.activeElement;
    handedOff = false;
    current = newSessionCwd(state);
    error.hidden = true;
    const row = rows().find((candidate) => candidate.dataset.path === current);
    input.value = row ? '' : current;
    markCurrent();
    if (row) {
      row.focus();
    } else {
      input.focus();
      input.select();
    }
  }

  return {
    el: root,
    /**
     * @param {AppState} state
     * @param {boolean} shown
     */
    update(state, shown) {
      const wasHidden = root.hidden;
      root.hidden = !shown;
      if (shown) {
        renderChoices(state);
        modeSelect.update(state.info?.permissionModes ?? [], state.draftMode);
        hint.textContent = state.draftMode === null ? '' : (MODE_HINTS[state.draftMode] ?? '');
      }
      if (shown && wasHidden) {
        open(state);
      } else if (!shown && !wasHidden && !handedOff && opener instanceof HTMLElement) {
        opener.focus();
      }
    },
  };
}
