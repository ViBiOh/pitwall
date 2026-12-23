import { ICON_SMALL } from '../constants.js';
import { MODE_HINTS, revealInvisible } from '../lib/format.js';
import { filterChoices, indexOfTyped, isProjectSearch, pickerChoices } from '../lib/picker.js';
import { knownDirectories, newSessionCwd } from '../lib/selectors.js';
import { withIcon } from './choice-select.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { arrowTarget, comboboxInput, markActive, optionRow, optionRows } from './listbox.js';
import { createModeSelect } from './mode-select.js';
import { createBusy } from './guards.js';
import { createDialog } from './overlay.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../lib/picker.js').Choice} Choice */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../../../protocol.js').HarnessInfo} HarnessInfo */

const LIST_ID = 'picker-list';

/**
 * A session keeps its harness for its whole life, so when the server offers several, each new
 * session asks for one and none is picked in advance.
 * @param {object} deps
 * @param {() => void} deps.onCancel
 * @param {(path: string, harness: string|null) => Promise<string|null>} deps.onStart the server's complaint, or null once started; harness is null when the server offers one only
 * @param {(mode: PermissionMode) => void} deps.onMode
 */
export function createPicker({ onCancel, onStart, onMode }) {
  const input = comboboxInput({
    listId: LIST_ID,
    id: 'picker-path',
    className: 'path-input',
    name: 'directory',
    placeholder: 'Project name or /path/to/directory',
    describedBy: 'picker-note',
  });
  const error = make('p', { class: 'dialog-error', role: 'alert', hidden: true });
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
  const harnessSelect = /** @type {HTMLSelectElement} */ (
    make('select', { class: 'mode-select', id: 'picker-harness', name: 'harness' })
  );
  const harnessField = make(
    'label',
    { class: 'field-label' },
    'Harness',
    withIcon('harness', harnessSelect),
  );
  const hint = make('p', { class: 'picker-hint muted' });
  const modeSelect = createModeSelect({
    onChange: async (mode) => {
      onMode(mode);
      return { mode };
    },
  });
  const modeField = make(
    'label',
    { class: 'field-label' },
    'Permission mode',
    withIcon('mode', modeSelect.el),
  );
  const submit = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'submit', class: 'primary' }, 'Start')
  );
  const cancel = make('button', { type: 'button', class: 'secondary' }, 'Cancel');
  const dialog = createDialog({
    name: 'picker',
    className: 'picker',
    tag: 'form',
    title: 'New session',
    onClose: onCancel,
    keepFocus: () => handedOff,
    children: [
      harnessField,
      make(
        'label',
        { class: 'field-label', for: 'picker-path' },
        'Search projects or enter a directory',
      ),
      input,
      note,
      error,
      choices,
      modeField,
      hint,
      make('div', { class: 'dialog-actions' }, cancel, submit),
    ],
  });
  const busy = createBusy({ form: dialog.panel, submit });

  /** @type {{favorites: Choice[], recent: Choice[]}} */
  let listed = { favorites: [], recent: [] };
  /** @type {Choice[]} */
  let shown = [];
  let active = -1;
  let listKey = '';
  let handedOff = false;
  /** @type {HarnessInfo[]} */
  let harnesses = [];
  let harnessKey = '';

  /**
   * @param {string} message
   * @param {HTMLElement} [field] where the person fixes it
   */
  function fail(message, field = input) {
    error.hidden = false;
    error.textContent = message;
    field.focus();
  }

  function syncHarness() {
    harnessField.hidden = harnesses.length < 2;
    const chosen = harnesses.find((harness) => harness.id === harnessSelect.value);
    const modes = chosen?.modes !== false;
    modeField.hidden = !modes;
    hint.hidden = !modes;
  }

  /** @param {HarnessInfo[]} offered */
  function listHarnesses(offered) {
    const key = offered.map((harness) => `${harness.id}\t${harness.label}`).join('\n');
    if (key === harnessKey) {
      return;
    }
    harnessKey = key;
    harnesses = offered;
    const picked = harnessSelect.value;
    harnessSelect.replaceChildren(
      make('option', { value: '', disabled: true }, 'Choose a harness'),
      ...offered.map((harness) => make('option', { value: harness.id }, harness.label)),
    );
    harnessSelect.value = offered.some((harness) => harness.id === picked) ? picked : '';
  }

  async function start() {
    const path = shown[active]?.path ?? input.value.trim();
    if (path === '') {
      fail('Enter a directory');
      return;
    }
    const harness = harnesses.length > 1 ? harnessSelect.value : null;
    if (harness === '') {
      fail('Choose a harness', harnessSelect);
      return;
    }
    if (busy.active) {
      return;
    }
    busy.begin();
    error.hidden = true;
    handedOff = true;
    const complaint = await onStart(path, harness);
    busy.end();
    if (complaint !== null) {
      handedOff = false;
      fail(complaint);
    }
  }

  function syncActive() {
    markActive(input, optionRows(choices), active);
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

  dialog.panel.addEventListener('submit', (event) => {
    event.preventDefault();
    start();
  });
  input.addEventListener('keydown', (event) => {
    const target = arrowTarget(event, active, shown.length);
    if (target !== null) {
      active = target;
      syncActive();
    }
  });
  input.addEventListener('input', () => {
    error.hidden = true;
    render(undefined);
  });
  cancel.addEventListener('click', () => onCancel());
  harnessSelect.addEventListener('change', () => {
    error.hidden = true;
    syncHarness();
  });

  /** @param {AppState} state */
  function open(state) {
    handedOff = false;
    error.hidden = true;
    harnessSelect.value = '';
    const cwd = newSessionCwd(state);
    input.value = indexOfTyped([...listed.favorites, ...listed.recent], cwd) === -1 ? cwd : '';
    render(cwd);
    input.focus();
    input.select();
  }

  return {
    el: dialog.el,
    /**
     * @param {AppState} state
     * @param {boolean} visible
     */
    update(state, visible) {
      const change = dialog.toggle(visible);
      if (visible) {
        const { info } = state;
        listed = pickerChoices({
          favorites: info?.favorites ?? [],
          defaultCwd: info?.defaultCwd ?? '',
          known: knownDirectories(state),
        });
        listHarnesses(state.info?.harnesses ?? []);
        modeSelect.update(state.info?.permissionModes ?? [], state.draftMode);
        hint.textContent = state.draftMode === null ? '' : (MODE_HINTS[state.draftMode] ?? '');
      }
      if (change === 'opened') {
        open(state);
      } else if (visible) {
        render(shown[active]?.path);
      }
      if (visible) {
        syncHarness();
      }
    },
  };
}
