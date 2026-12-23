import { COPY_LABEL_CHARS, PIN_THRESHOLD_PX, TRACE_RENDER_MAX } from '../constants.js';
import { oneLine, plural, revealInvisible } from '../lib/format.js';
import { TRACE_KINDS, clockTime, countKinds, filterTrace, traceLine } from '../lib/trace.js';
import { isLiveId, openSessionId } from '../lib/selectors.js';
import { iconButton } from './buttons.js';
import { copyButton } from './copy-button.js';
import { make, reconcile, setChildren } from './dom.js';
import { KEYS } from './platform.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').TraceEntry} TraceEntry */
/** @typedef {import('../../../protocol.js').TraceKind} TraceKind */

/**
 * @param {TraceEntry} entry
 * @returns {HTMLElement}
 */
function renderRow(entry) {
  return make(
    'li',
    { class: `trace-row trace-${entry.kind}` },
    make('span', { class: 'trace-time' }, clockTime(entry.ts)),
    make('span', { class: 'trace-kind' }, entry.kind),
    make(
      'span',
      { class: 'trace-text' },
      make('span', { class: 'trace-title' }, revealInvisible(entry.title)),
      entry.detail === null
        ? null
        : make('span', { class: 'trace-detail' }, revealInvisible(entry.detail)),
    ),
    copyButton(
      traceLine(entry),
      `Copy line: ${oneLine(revealInvisible(entry.title), COPY_LABEL_CHARS)}`,
    ),
  );
}

/**
 * @param {object} deps
 * @param {() => void} deps.onClose
 */
export function createActivityPanel({ onClose }) {
  const closeButton = iconButton({
    icon: 'x',
    label: 'Close activity',
    shortcut: KEYS.activity,
  });
  const count = make('span', { class: 'activity-count muted' });
  const search = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'search',
      class: 'activity-search',
      placeholder: 'Filter lines',
      'aria-label': 'Filter lines',
      autocomplete: 'off',
      spellcheck: false,
    })
  );
  const chips = new Map(
    TRACE_KINDS.map((kind) => [
      kind,
      make('button', { type: 'button', class: `kind-chip trace-${kind}`, 'aria-pressed': 'false' }),
    ]),
  );
  const rows = make('ol', { class: 'trace' });
  const empty = make('p', { class: 'activity-empty muted' });
  const scroller = make(
    'div',
    { class: 'activity-scroll', tabindex: 0, 'aria-label': 'Activity log' },
    rows,
    empty,
  );
  const latest = make('button', { type: 'button', class: 'new-pill', hidden: true }, 'Latest ↓');
  const root = make(
    'aside',
    { class: 'activity', 'aria-label': 'Activity', hidden: true },
    make(
      'div',
      { class: 'activity-head' },
      make('h2', null, 'Activity'),
      count,
      make('span', { class: 'spacer' }),
      closeButton,
    ),
    make(
      'div',
      { class: 'activity-filters' },
      search,
      make('div', { class: 'kind-chips', role: 'group', 'aria-label': 'Kinds' }, [
        ...chips.values(),
      ]),
    ),
    make('div', { class: 'activity-body' }, scroller, latest),
  );

  /** @type {Set<TraceKind>} */
  const kinds = new Set();
  /** @type {AppState|null} */
  let lastState = null;
  let following = true;

  const nearBottom = () =>
    scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= PIN_THRESHOLD_PX;
  const toBottom = () => {
    scroller.scrollTop = scroller.scrollHeight;
    latest.hidden = true;
    following = true;
  };

  /** @type {TraceEntry[]|null} */
  let drawnEntries = null;
  let drawnKinds = '';
  let drawnText = '';

  /** @param {AppState} state */
  function render(state) {
    const openId = openSessionId(state);
    const all = openId !== null && state.trace.sessionId === openId ? state.trace.entries : [];
    const kindsKey = [...kinds].join();
    if (all === drawnEntries && kindsKey === drawnKinds && search.value === drawnText) {
      return;
    }
    if (all !== drawnEntries || kindsKey !== drawnKinds) {
      const counts = countKinds(all);
      for (const [kind, chip] of chips) {
        setChildren(chip, kind, make('span', { class: 'kind-count' }, counts[kind]));
        chip.setAttribute('aria-pressed', String(kinds.has(kind)));
      }
    }
    drawnEntries = all;
    drawnKinds = kindsKey;
    drawnText = search.value;
    const shown = filterTrace(all, { kinds, text: search.value });
    const visible = shown.slice(-TRACE_RENDER_MAX);
    const byKey = new Map(visible.map((entry) => [String(entry.seq), entry]));
    const before = scroller.scrollHeight;
    reconcile(
      rows,
      [...byKey.keys()],
      () => 1,
      (key) => renderRow(/** @type {TraceEntry} */ (byKey.get(key))),
    );
    count.textContent =
      shown.length > visible.length
        ? `last ${visible.length} of ${shown.length}`
        : plural(shown.length, 'line');
    empty.hidden = visible.length > 0;
    empty.textContent = all.length === 0 ? 'Waiting for activity…' : 'No line matches the filter';
    if (following) {
      toBottom();
    } else if (scroller.scrollHeight > before) {
      latest.hidden = false;
    }
  }

  scroller.addEventListener('scroll', () => {
    following = nearBottom();
    if (following) {
      latest.hidden = true;
    }
  });
  latest.addEventListener('click', toBottom);
  closeButton.addEventListener('click', () => onClose());
  search.addEventListener('input', () => {
    following = true;
    if (lastState) {
      render(lastState);
    }
  });
  for (const [kind, chip] of chips) {
    chip.addEventListener('click', () => {
      if (!kinds.delete(kind)) {
        kinds.add(kind);
      }
      following = true;
      if (lastState) {
        render(lastState);
      }
    });
  }

  return {
    el: root,
    hasFocus: () => root.contains(document.activeElement),
    /**
     * @param {AppState} state
     * @returns {boolean} whether the panel is on screen
     */
    update(state) {
      const openId = openSessionId(state);
      const open = state.ui.activityOpen && openId !== null && isLiveId(state, openId);
      root.hidden = !open;
      if (open) {
        lastState = state;
        render(state);
      }
      return open;
    },
  };
}
