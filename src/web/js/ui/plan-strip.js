import { ICON_SMALL } from '../constants.js';
import { revealInvisible } from '../lib/format.js';
import {
  newlyCompleted,
  planHeadline,
  planMark,
  planStatusText,
  summarizePlan,
} from '../lib/plan.js';
import { make, reconcile, setChildren } from './dom.js';
import { icon } from './icons.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').PlanItem} PlanItem */

/**
 * @param {PlanItem} item
 * @returns {HTMLElement}
 */
function renderItem(item) {
  return make(
    'li',
    { class: `todo todo-${item.status}` },
    make('span', { class: 'todo-mark', 'aria-hidden': 'true' }, planMark(item.status)),
    make('span', { class: 'sr-only' }, `${planStatusText(item.status)}: `),
    revealInvisible(
      item.status === 'in_progress' ? (item.activeForm ?? item.content) : item.content,
    ),
  );
}

export function createPlanStrip() {
  const progress = make('span', { class: 'plan-progress' });
  const progressText = make('span', { class: 'sr-only' });
  const headline = make('span', { class: 'plan-headline' });
  const list = make('ul', { class: 'todos plan-list', id: 'plan-list', hidden: true });
  const chevron = make('span', { class: 'plan-chevron' }, icon('chevron', ICON_SMALL));
  const toggle = make(
    'button',
    {
      type: 'button',
      class: 'plan-toggle',
      'aria-expanded': 'false',
      'aria-controls': 'plan-list',
    },
    progress,
    progressText,
    headline,
    chevron,
  );
  const announcer = make('p', { class: 'sr-only', role: 'status' });
  const root = make(
    'section',
    { class: 'plan-strip', 'aria-label': 'Plan', hidden: true },
    toggle,
    list,
    announcer,
  );

  /** @type {Map<string, boolean>} */
  const expanded = new Map();
  let sessionId = '';
  /** @type {PlanItem[]|null} */
  let seen = null;
  /** @type {AppState|null} */
  let lastState = null;

  toggle.addEventListener('click', () => {
    expanded.set(sessionId, !(expanded.get(sessionId) ?? false));
    if (lastState !== null) {
      draw(lastState);
    }
  });

  /** @param {AppState} state */
  function draw(state) {
    lastState = state;
    const { route } = state;
    const current = route.view === 'session' ? route.id : '';
    const items = current === '' ? undefined : state.plan[current];
    if (current !== sessionId) {
      sessionId = current;
      seen = null;
      setChildren(announcer);
    }
    for (const key of expanded.keys()) {
      if (!state.sessions.some((session) => session.id === key)) {
        expanded.delete(key);
      }
    }
    if (items === undefined || items.length === 0) {
      root.hidden = true;
      seen = null;
      return;
    }
    root.hidden = false;
    const summary = summarizePlan(items);
    const open = expanded.get(current) ?? false;
    const done = summary?.done ?? 0;
    progress.textContent = `${done}/${items.length}`;
    progressText.textContent = ' plan steps done. ';
    headline.textContent = revealInvisible(planHeadline(items));
    toggle.setAttribute('aria-expanded', String(open));
    list.hidden = !open;
    root.dataset.open = String(open);
    if (open) {
      const byId = new Map(items.map((item) => [item.id, item]));
      /** @param {string} key */
      const itemOf = (key) => /** @type {PlanItem} */ (byId.get(key));
      reconcile(
        list,
        items.map((item) => item.id),
        (key) => `${itemOf(key).status}|${itemOf(key).content}|${itemOf(key).activeForm}`,
        (key) => renderItem(itemOf(key)),
      );
    }
    if (seen !== null) {
      const finished = newlyCompleted(seen, items);
      const text = finished.map((item) => revealInvisible(item.content)).join(', ');
      if (finished.length > 0) {
        setChildren(announcer, `Completed: ${text}`);
      }
    }
    seen = items;
  }

  return {
    el: root,
    /** @param {AppState} state */
    update: draw,
  };
}
