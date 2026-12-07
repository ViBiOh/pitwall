import { STATUS_LABELS, relativeTime, revealInvisible } from '../lib/format.js';
import { keepActive, wrapIndex } from '../lib/listbox.js';
import { switcherEntries } from '../lib/switcher.js';
import { make, setChildren } from './dom.js';
import { markActive, optionRow } from './listbox.js';
import { createOverlay, dialogHead } from './overlay.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../lib/switcher.js').SwitcherEntry} SwitcherEntry */

const LIST_ID = 'switcher-list';

/**
 * @param {object} deps
 * @param {() => void} deps.onClose
 * @param {(sessionId: string) => void} deps.onOpen
 */
export function createSwitcher({ onClose, onOpen }) {
  const input = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'text',
      class: 'path-input switcher-input',
      name: 'switcher',
      role: 'combobox',
      placeholder: 'Search sessions by title or project',
      autocomplete: 'off',
      spellcheck: false,
      'aria-label': 'Search sessions',
      'aria-autocomplete': 'list',
      'aria-expanded': 'true',
      'aria-controls': LIST_ID,
    })
  );
  const list = make('ul', { class: 'switcher-list', id: LIST_ID, role: 'listbox' });
  const empty = make('p', { class: 'muted switcher-empty', hidden: true }, 'No session matches.');
  const more = make(
    'p',
    { class: 'muted switcher-more', hidden: true },
    'Past sessions show here as far as the sidebar has loaded them.',
  );
  const head = dialogHead({ title: 'Go to session', onClose });
  const dialog = make(
    'div',
    {
      class: 'dialog switcher',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Go to session',
    },
    head.el,
    input,
    list,
    empty,
    more,
  );
  const overlay = createOverlay({ panel: dialog, onClose, keepFocus: () => picked });

  /** @type {SwitcherEntry[]} */
  let shown = [];
  let active = 0;
  let listKey = '';
  /** @type {AppState|null} */
  let latest = null;
  let picked = false;

  const rows = () => Array.from(list.querySelectorAll('li'));

  function syncActive() {
    markActive(input, rows(), active);
  }

  /** @param {string} sessionId */
  function pick(sessionId) {
    picked = true;
    onOpen(sessionId);
  }

  /**
   * @param {SwitcherEntry} entry
   * @param {number} index
   * @param {number} now
   */
  function row(entry, index, now) {
    return optionRow(
      { id: `${LIST_ID}-${index}`, className: 'switcher-option', onPick: () => pick(entry.id) },
      make('span', { class: 'switcher-title' }, revealInvisible(entry.title)),
      make('span', { class: 'switcher-project' }, revealInvisible(entry.project)),
      entry.status === null
        ? make('span', { class: 'switcher-meta' }, relativeTime(entry.activity, now))
        : make('span', { class: 'chip switcher-status' }, STATUS_LABELS[entry.status]),
    );
  }

  /**
   * @param {AppState} state
   * @param {boolean} fromTop a new query makes the best match the active row
   */
  function render(state, fromTop) {
    latest = state;
    const entries = switcherEntries(state, input.value);
    const now = Date.now();
    const key = [
      input.value,
      ...entries.map(
        (entry) =>
          `${entry.id}|${entry.title}|${entry.project}|${entry.status ?? relativeTime(entry.activity, now)}`,
      ),
    ].join('\n');
    more.hidden = !state.past.hasMore && state.projectFilter === null;
    if (key === listKey) {
      return;
    }
    const kept = fromTop ? undefined : shown[active]?.id;
    listKey = key;
    shown = entries;
    active = keepActive(
      kept,
      entries.map((entry) => entry.id),
    );
    setChildren(
      list,
      entries.map((entry, position) => row(entry, position, now)),
    );
    empty.hidden = entries.length > 0;
    syncActive();
  }

  input.addEventListener('input', () => {
    if (latest !== null) {
      render(latest, true);
    }
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.target !== input || event.isComposing) {
      return;
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && shown.length > 0) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      active = wrapIndex(active, step, shown.length);
      syncActive();
      return;
    }
    // The page would otherwise take Enter to send the message being written
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      const entry = shown[active];
      if (entry !== undefined) {
        pick(entry.id);
      }
    }
  });

  return {
    el: overlay.el,
    /**
     * @param {AppState} state
     * @param {boolean} visible
     */
    update(state, visible) {
      const change = overlay.toggle(visible);
      const opened = change === 'opened';
      if (opened) {
        picked = false;
        input.value = '';
        listKey = '';
        active = 0;
      }
      if (visible) {
        render(state, opened);
      }
      if (opened) {
        input.focus();
      }
    },
  };
}
