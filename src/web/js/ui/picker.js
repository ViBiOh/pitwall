import { ICON_SMALL } from '../constants.js';
import { MODE_HINTS, revealInvisible } from '../lib/format.js';
import { wrapIndex } from '../lib/listbox.js';
import { filterChoices, indexOfTyped, isProjectSearch, pickerChoices } from '../lib/picker.js';
import { knownDirectories, newSessionCwd } from '../lib/selectors.js';
import { withIcon } from './choice-select.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { markActive, optionRow } from './listbox.js';
import { createModeSelect } from './mode-select.js';
import { createOverlay, dialogHead } from './overlay.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../lib/picker.js').Choice} Choice */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */

const LIST_ID = 'picker-list';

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
      role: 'combobox',
      placeholder: 'Project name or /path/to/directory',
      autocomplete: 'off',
      spellcheck: false,
      'aria-autocomplete': 'list',
      'aria-expanded': 'true',
      'aria-controls': LIST_ID,
      'aria-describedby': 'picker-note',
    })
  );
  const error = make('p', { class: 'picker-error', role: 'alert', hidden: true });
  const note = make(
    'p',
    { class: 'picker-note muted', id: 'picker-note', hidden: true },
    'Project settings and hooks in this folder will load',
  );
  const choices = make('div', {
    class: 'picker-choices',
    id: LIST_ID,
    role: 'listbox',
    'aria-label': 'Projects',
  });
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
  const head = dialogHead({ title: 'New session', id: 'picker-heading', onClose: onCancel });
  const form = make(
    'form',
    {
      class: 'dialog picker',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'picker-heading',
    },
    head.el,
    make(
      'label',
      { class: 'field-label', for: 'picker-path' },
      'Search projects or enter a directory',
    ),
    input,
    note,
    error,
    choices,
    make('label', { class: 'field-label' }, 'Permission mode', withIcon('mode', modeSelect.el)),
    hint,
    make('div', { class: 'picker-actions' }, cancel, submit),
  );
  const overlay = createOverlay({ panel: form, onClose: onCancel, keepFocus: () => handedOff });

  /** @type {{favorites: Choice[], recent: Choice[]}} */
  let listed = { favorites: [], recent: [] };
  /** @type {Choice[]} */
  let shown = [];
  let active = -1;
  let listKey = '';
  let starting = false;
  let handedOff = false;

  /** @param {string} message */
  function fail(message) {
    error.hidden = false;
    error.textContent = message;
    input.focus();
  }

  async function start() {
    const path = shown[active]?.path ?? input.value.trim();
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

  function syncActive() {
    markActive(input, Array.from(choices.querySelectorAll('li')), active);
    note.hidden = active !== -1 || input.value.trim() === '';
  }

  /**
   * @param {Choice} item
   * @param {number} index
   */
  function row(item, index) {
    const option = optionRow(
      {
        id: `${LIST_ID}-${index}`,
        className: 'row-button picker-row',
        onPick: () => {
          active = index;
          start();
        },
      },
      icon('folder', ICON_SMALL),
      make('span', { class: 'picker-name' }, revealInvisible(item.label)),
      item.isDefault ? make('span', { class: 'chip' }, 'default') : null,
      make('span', { class: 'picker-dir' }, make('span', null, revealInvisible(item.path))),
    );
    option.setAttribute('title', item.path);
    option.dataset.path = item.path;
    return option;
  }

  /**
   * @param {string} title
   * @param {Choice[]} items
   * @param {number} offset index of the first item among every row shown
   */
  function group(title, items, offset) {
    return items.length === 0
      ? null
      : make(
          'section',
          { class: 'picker-group', role: 'presentation' },
          make('h3', { class: 'picker-heading', 'aria-hidden': 'true' }, title),
          make(
            'ul',
            { role: 'group', 'aria-label': title },
            items.map((item, index) => row(item, offset + index)),
          ),
        );
  }

  /**
   * @param {string|undefined} keep the directory to keep active, undefined to pick from the field
   */
  function render(keep) {
    const filtered = filterChoices(listed, input.value);
    const key = JSON.stringify([input.value, filtered]);
    if (key !== listKey) {
      listKey = key;
      shown = [...filtered.favorites, ...filtered.recent];
      setChildren(
        choices,
        group('Favorites', filtered.favorites, 0),
        group('Recent projects', filtered.recent, filtered.favorites.length),
      );
    }
    const kept = shown.findIndex((choice) => choice.path === keep);
    const typed = indexOfTyped(shown, input.value);
    if (kept !== -1) {
      active = kept;
    } else if (typed !== -1) {
      active = typed;
    } else {
      active = isProjectSearch(input.value) && shown.length > 0 ? 0 : -1;
    }
    syncActive();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    start();
  });
  input.addEventListener('keydown', (event) => {
    if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.isComposing) {
      return;
    }
    event.preventDefault();
    if (shown.length === 0) {
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : -1;
    active =
      active === -1 && step === -1 ? shown.length - 1 : wrapIndex(active, step, shown.length);
    syncActive();
  });
  input.addEventListener('input', () => {
    error.hidden = true;
    render(undefined);
  });
  cancel.addEventListener('click', () => onCancel());

  /** @param {AppState} state */
  function open(state) {
    handedOff = false;
    error.hidden = true;
    const cwd = newSessionCwd(state);
    input.value = indexOfTyped([...listed.favorites, ...listed.recent], cwd) === -1 ? cwd : '';
    render(cwd);
    input.focus();
    input.select();
  }

  return {
    el: overlay.el,
    /**
     * @param {AppState} state
     * @param {boolean} visible
     */
    update(state, visible) {
      const change = overlay.toggle(visible);
      if (visible) {
        const { info } = state;
        listed = pickerChoices({
          favorites: info?.favorites ?? [],
          defaultCwd: info?.defaultCwd ?? '',
          known: knownDirectories(state),
        });
        modeSelect.update(state.info?.permissionModes ?? [], state.draftMode);
        hint.textContent = state.draftMode === null ? '' : (MODE_HINTS[state.draftMode] ?? '');
      }
      if (change === 'opened') {
        open(state);
      } else if (visible) {
        render(shown[active]?.path);
      }
    },
  };
}
