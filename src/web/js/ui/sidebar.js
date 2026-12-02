import { ICON_MEDIUM, ICON_SMALL } from '../constants.js';
import { relativeTime, revealInvisible } from '../lib/format.js';
import { planBadge } from '../lib/plan.js';
import { projectName, projectOptions } from '../lib/projects.js';
import { openCwd, serverProjects, sidebarGroups } from '../lib/selectors.js';
import { backgroundLabel } from '../lib/tasks.js';
import { nameHue, hostTitle } from '../lib/host.js';
import { make, reconcile, setChildren, setCss } from './dom.js';
import { icon } from './icons.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../lib/projects.js').ProjectGroup} ProjectGroup */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */

const CONNECTION_LABELS = {
  connecting: 'Connecting',
  open: 'Connected',
  reconnecting: 'Reconnecting',
  unauthorized: 'Signed out',
  refused: 'Too many tabs',
};

/**
 * @param {object} deps
 * @param {() => void} deps.onNew
 * @param {(sessionId: string) => void} deps.onOpen
 * @param {() => void} deps.onMore
 * @param {(cwd: string|null) => void} deps.onFilter
 * @param {(show: boolean) => void} deps.onShowArchived
 * @param {(item: PastSession, archived: boolean) => void} deps.onArchive
 * @param {(item: PastSession) => void} deps.onDelete
 * @param {(cwd: string|null) => void} deps.onCleanup the project to clean up, null for every project
 * @param {() => void} deps.onSignOut
 */
export function createSidebar({
  onNew,
  onOpen,
  onMore,
  onFilter,
  onShowArchived,
  onArchive,
  onDelete,
  onCleanup,
  onSignOut,
}) {
  const groups = make('div', { class: 'project-groups' });
  const empty = make('p', { class: 'muted sidebar-empty' });
  const more = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'button', class: 'link-button', hidden: true }, 'Load more')
  );
  const filter = /** @type {HTMLSelectElement} */ (
    make('select', { class: 'project-filter', 'aria-label': 'Filter by project' })
  );
  const filterRow = make(
    'div',
    { class: 'sidebar-filter', hidden: true },
    icon('folder', ICON_SMALL),
    filter,
  );
  const archivedToggle = /** @type {HTMLInputElement} */ (
    make('input', { type: 'checkbox', name: 'show-archived' })
  );
  const tools = make(
    'div',
    { class: 'sidebar-tools' },
    make('label', { class: 'check-row' }, archivedToggle, 'Show archived'),
    make(
      'button',
      {
        type: 'button',
        class: 'link-button',
        on: { click: () => onCleanup(filterCwd) },
      },
      icon('broom', ICON_SMALL),
      'Clean up…',
    ),
  );
  const menu = make('div', {
    class: 'row-menu',
    role: 'menu',
    'aria-label': 'Session actions',
    hidden: true,
  });
  const nav = make('nav', { class: 'sidebar-nav', 'aria-label': 'Sessions' }, groups, empty, more);
  const signOut = make(
    'button',
    { type: 'button', class: 'link-button sign-out', on: { click: () => onSignOut() } },
    'Sign out',
  );
  const cwd = make('span', { class: 'sidebar-cwd' });
  const hostDot = make('span', { class: 'host-dot' });
  const hostName = make('span', { class: 'host-name' });
  const hostLabel = make('span', { class: 'sidebar-host' }, hostDot, hostName);
  const dot = make('span', { class: 'conn-dot' });
  const connection = make(
    'span',
    { class: 'sidebar-conn' },
    dot,
    make('span', { class: 'conn-label' }),
  );
  let filterKey = '';
  /** @type {string[]} */
  let shownOrder = [];
  /** @type {Map<string, HTMLElement>} */
  const lists = new Map();
  /** @type {string|null} */
  let filterCwd = null;
  /** @type {{id: string, archived: boolean}|null} */
  let menuFor = null;
  more.addEventListener('click', () => onMore());
  archivedToggle.addEventListener('change', () => onShowArchived(archivedToggle.checked));
  filter.addEventListener('change', () => onFilter(filter.value === '' ? null : filter.value));

  const newButton = make(
    'button',
    { type: 'button', class: 'primary small', on: { click: () => onNew() } },
    icon('plus', ICON_SMALL),
    'New',
  );

  const root = make(
    'aside',
    { class: 'sidebar', 'aria-label': 'Sidebar' },
    make(
      'div',
      { class: 'sidebar-head' },
      make('span', { class: 'wordmark-small' }, 'pitwall'),
      newButton,
    ),
    filterRow,
    tools,
    nav,
    menu,
    make(
      'div',
      { class: 'sidebar-foot' },
      make('div', { class: 'foot-row' }, hostLabel, make('span', { class: 'spacer' }), connection),
      make('code', { class: 'sidebar-cwd-wrap' }, cwd),
      signOut,
    ),
  );

  /** @param {string} sessionId */
  const triggerOf = (sessionId) =>
    Array.from(groups.querySelectorAll('button')).find(
      (button) => button.dataset.session === sessionId && button.dataset.menu === 'true',
    ) ?? null;

  /** @param {boolean} refocus */
  function closeMenu(refocus) {
    if (menuFor === null) {
      return;
    }
    const trigger = triggerOf(menuFor.id);
    menuFor = null;
    menu.hidden = true;
    document.removeEventListener('pointerdown', dismiss);
    trigger?.setAttribute('aria-expanded', 'false');
    if (refocus) {
      trigger?.focus();
    }
  }

  /** @param {Event} event */
  function dismiss(event) {
    const { target } = event;
    const trigger = menuFor === null ? null : triggerOf(menuFor.id);
    if (target instanceof Node && !menu.contains(target) && !trigger?.contains(target)) {
      closeMenu(false);
    }
  }

  /**
   * @param {string} iconName
   * @param {string} label
   * @param {() => void} run
   * @param {boolean} [danger]
   */
  function menuItem(iconName, label, run, danger = false) {
    return make(
      'button',
      {
        type: 'button',
        role: 'menuitem',
        class: danger ? 'menu-item menu-danger' : 'menu-item',
        on: {
          click: () => {
            closeMenu(true);
            run();
          },
        },
      },
      icon(iconName, ICON_SMALL),
      label,
    );
  }

  /**
   * @param {HTMLElement} trigger
   * @param {PastSession} item
   */
  function openMenu(trigger, item) {
    closeMenu(false);
    menuFor = { id: item.id, archived: item.archived };
    setChildren(
      menu,
      menuItem(
        item.archived ? 'unarchive' : 'archive',
        item.archived ? 'Unarchive' : 'Archive',
        () => onArchive(item, !item.archived),
      ),
      menuItem('trash', 'Delete…', () => onDelete(item), true),
    );
    const offset = trigger.getBoundingClientRect().bottom - root.getBoundingClientRect().top;
    setCss(menu, '--menu-top', `${offset}px`);
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', dismiss);
    menu.querySelector('button')?.focus();
  }

  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      closeMenu(true);
      return;
    }
    const items = Array.from(menu.querySelectorAll('button'));
    const current = items.findIndex((button) => button === document.activeElement);
    /** @type {Record<string, number>} */
    const targets = {
      ArrowDown: (current + 1) % items.length,
      ArrowUp: (current - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    };
    if (event.key in targets) {
      event.preventDefault();
      items[targets[event.key]].focus();
    }
  });
  nav.addEventListener('scroll', () => closeMenu(false));

  /** @param {AppState} state */
  function syncMenu(state) {
    if (menuFor === null) {
      return;
    }
    const open = menuFor;
    const item = state.past.items.find((candidate) => candidate.id === open.id);
    const trigger = triggerOf(open.id);
    if (!item || item.archived !== open.archived || trigger === null) {
      closeMenu(false);
      return;
    }
    trigger.setAttribute('aria-expanded', 'true');
  }

  /**
   * @param {SessionSummary} session
   * @param {AppState} state
   * @param {string|null} selected
   * @param {number} now
   */
  function liveRow(session, state, selected, now) {
    const plan = planBadge(session.plan);
    return make(
      'li',
      null,
      make(
        'button',
        {
          type: 'button',
          class: 'row-button',
          'aria-current': session.id === selected ? 'page' : false,
          'data-session': session.id,
          on: { click: () => onOpen(session.id) },
        },
        make(
          'span',
          { class: `status-dot dot-${session.status}`, title: session.status },
          make('span', { class: 'sr-only' }, session.status),
        ),
        make('span', { class: 'row-title' }, revealInvisible(session.title)),
        state.attention.includes(session.id)
          ? make(
              'span',
              { class: 'attention-dot', title: 'Needs attention' },
              make('span', { class: 'sr-only' }, 'Needs attention'),
            )
          : null,
        plan === null
          ? null
          : make(
              'span',
              { class: 'plan-badge', title: plan.title },
              make('span', { 'aria-hidden': 'true' }, plan.text),
              make('span', { class: 'sr-only' }, plan.title),
            ),
        session.backgroundTasks > 0
          ? make(
              'span',
              { class: 'bg-marker', title: backgroundLabel(session.backgroundTasks) },
              icon('activity', ICON_SMALL),
              session.backgroundTasks,
            )
          : null,
        make('span', { class: 'row-meta' }, relativeTime(session.lastActivityAt, now)),
      ),
    );
  }

  /**
   * @param {PastSession} item
   * @param {string|null} selected
   * @param {number} now
   */
  function pastRow(item, selected, now) {
    const trigger = make(
      'button',
      {
        type: 'button',
        class: 'icon-button small row-menu-button',
        'aria-label': `Actions for ${revealInvisible(item.title)}`,
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'data-session': item.id,
        'data-menu': 'true',
      },
      icon('more', ICON_MEDIUM),
    );
    trigger.addEventListener('click', () => {
      if (menuFor?.id === item.id) {
        closeMenu(true);
      } else {
        openMenu(trigger, item);
      }
    });
    return make(
      'li',
      { class: item.archived ? 'session-row is-archived' : 'session-row' },
      make(
        'button',
        {
          type: 'button',
          class: 'row-button row-muted',
          'aria-current': item.id === selected ? 'page' : false,
          'data-session': item.id,
          on: { click: () => onOpen(item.id) },
        },
        make('span', { class: 'row-title' }, revealInvisible(item.title)),
        item.archived ? make('span', { class: 'chip' }, 'archived') : null,
        item.recentlyActive ? make('span', { class: 'chip chip-warn' }, 'recently active') : null,
        item.gitBranch ? make('span', { class: 'chip' }, revealInvisible(item.gitBranch)) : null,
        make('span', { class: 'row-meta' }, relativeTime(item.lastModified, now)),
      ),
      trigger,
    );
  }

  /**
   * @param {SessionSummary} session
   * @param {AppState} state
   * @param {string|null} selected
   * @param {number} now
   * @returns {string}
   */
  function liveSignature(session, state, selected, now) {
    return [
      session.title,
      session.status,
      session.backgroundTasks,
      session.plan?.done,
      session.plan?.total,
      relativeTime(session.lastActivityAt, now),
      session.id === selected,
      state.attention.includes(session.id),
    ].join('|');
  }

  /**
   * @param {PastSession} item
   * @param {string|null} selected
   * @param {number} now
   * @returns {string}
   */
  function pastSignature(item, selected, now) {
    return [
      item.title,
      relativeTime(item.lastModified, now),
      item.recentlyActive,
      item.gitBranch,
      item.archived,
      item.id === selected,
    ].join('|');
  }

  /**
   * @param {ProjectGroup} group
   * @returns {HTMLElement}
   */
  function renderGroup(group) {
    const list = make('ul', { class: 'session-list' });
    lists.set(group.cwd, list);
    return make(
      'section',
      { class: 'project-group' },
      make(
        'div',
        { class: 'project-head' },
        make(
          'h2',
          { class: 'project-heading', title: group.cwd },
          icon('folder', ICON_SMALL),
          make('span', null, revealInvisible(group.label)),
        ),
        make(
          'button',
          {
            type: 'button',
            class: 'icon-button small group-action',
            title: 'Clean up…',
            'aria-label': `Clean up ${revealInvisible(group.label)}`,
            on: { click: () => onCleanup(group.cwd) },
          },
          icon('broom', ICON_SMALL),
        ),
      ),
      list,
    );
  }

  /**
   * @param {ProjectGroup[]} grouped
   * @returns {ProjectGroup[]} the groups in the order to show: unchanged while focus is inside the list, so a row never moves under the pointer
   */
  function stableOrder(grouped) {
    if (!nav.contains(document.activeElement) || shownOrder.length === 0) {
      return grouped;
    }
    const byCwd = new Map(grouped.map((group) => [group.cwd, group]));
    const kept = shownOrder.flatMap((cwd) => byCwd.get(cwd) ?? []);
    const keptKeys = new Set(kept.map((group) => group.cwd));
    return [...kept, ...grouped.filter((group) => !keptKeys.has(group.cwd))];
  }

  /** @returns {{id: string, menu: boolean}|null} the session control that has focus */
  function focusedRow() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active.dataset.session === undefined) {
      return null;
    }
    return nav.contains(active)
      ? { id: active.dataset.session, menu: active.dataset.menu === 'true' }
      : null;
  }

  /** @param {{id: string, menu: boolean}} row */
  function restoreFocus(row) {
    const target = Array.from(groups.querySelectorAll('button')).find(
      (button) =>
        button.dataset.session === row.id && (button.dataset.menu === 'true') === row.menu,
    );
    if (target && document.activeElement !== target) {
      target.focus();
    }
  }

  /** @param {AppState} state */
  function updateFilter(state) {
    const options = projectOptions({
      sessions: state.sessions,
      past: state.past.items,
      known: serverProjects(state),
    });
    const active = state.projectFilter;
    if (active !== null && !options.some((option) => option.cwd === active)) {
      options.push({ cwd: active, label: projectName(active) });
    }
    filterRow.hidden = options.length < 2 && active === null;
    const key = options.map((option) => `${option.cwd}\n${option.label}`).join('\n');
    if (key !== filterKey) {
      filterKey = key;
      filter.replaceChildren(
        make('option', { value: '' }, 'All projects'),
        ...options.map((option) =>
          make('option', { value: option.cwd, title: option.cwd }, revealInvisible(option.label)),
        ),
      );
    }
    filter.value = active ?? '';
  }

  return {
    el: root,
    focusFallback: () => newButton.focus(),
    /**
     * @param {AppState} state
     * @param {number} now
     */
    update(state, now) {
      const selected = state.route.view === 'session' ? state.route.id : null;
      filterCwd = state.projectFilter;
      archivedToggle.checked = state.showArchived;
      updateFilter(state);
      const focused = focusedRow();
      const grouped = stableOrder(sidebarGroups(state));
      shownOrder = grouped.map((group) => group.cwd);
      const byCwd = new Map(grouped.map((group) => [group.cwd, group]));
      /** @param {string} key */
      const groupOf = (key) => /** @type {ProjectGroup} */ (byCwd.get(key));
      reconcile(
        groups,
        shownOrder,
        (key) => groupOf(key).label,
        (key) => renderGroup(groupOf(key)),
      );
      for (const group of grouped) {
        const live = new Map(group.live.map((session) => [`live:${session.id}`, session]));
        const past = new Map(group.past.map((item) => [`past:${item.id}`, item]));
        reconcile(
          /** @type {HTMLElement} */ (lists.get(group.cwd)),
          [...live.keys(), ...past.keys()],
          (key) => {
            const session = live.get(key);
            return session
              ? liveSignature(session, state, selected, now)
              : pastSignature(/** @type {PastSession} */ (past.get(key)), selected, now);
          },
          (key) => {
            const session = live.get(key);
            return session
              ? liveRow(session, state, selected, now)
              : pastRow(/** @type {PastSession} */ (past.get(key)), selected, now);
          },
        );
      }
      for (const cwd of lists.keys()) {
        if (!byCwd.has(cwd)) {
          lists.delete(cwd);
        }
      }
      if (focused !== null) {
        restoreFocus(focused);
      }
      syncMenu(state);
      empty.hidden = grouped.length > 0 || state.past.loading;
      empty.textContent =
        state.projectFilter === null ? 'No sessions yet' : 'No sessions in this project';
      more.hidden = !state.past.hasMore;
      more.disabled = state.past.loading;

      const shown = openCwd(state) ?? state.info?.defaultCwd ?? '';
      cwd.textContent = revealInvisible(shown);
      cwd.title = shown;
      const name = state.info?.name ?? state.lastName ?? '';
      hostName.textContent = revealInvisible(name);
      hostLabel.hidden = name === '';
      hostLabel.title = hostTitle(state.info, name);
      setCss(hostDot, '--host-hue', String(nameHue(name)));
      dot.className = `conn-dot conn-${state.connection}`;
      setChildren(
        /** @type {Element} */ (connection.lastChild),
        CONNECTION_LABELS[state.connection],
      );
    },
  };
}
