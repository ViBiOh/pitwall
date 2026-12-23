import { ICON_SMALL } from '../constants.js';
import { CONNECTION_LABELS, revealInvisible } from '../lib/format.js';
import { foldedStatus, projectName, projectOptions } from '../lib/projects.js';
import {
  listedSessions,
  openCwd,
  openSessionId,
  serverProjects,
  sidebarGroups,
} from '../lib/selectors.js';
import { hostLocation, hostTitle } from '../lib/host.js';
import { currentTheme, productName, themeChoices } from '../lib/theme.js';
import { CONNECTION_TONES, DOT_TONES, withTone } from '../lib/tones.js';
import { iconButton } from './buttons.js';
import { make, reconcile, setChildren } from './dom.js';
import { icon } from './icons.js';
import { KEYS, PLATFORM, withShortcut } from './platform.js';
import { createRowMenu } from './row-menu.js';
import { DOT_LABELS, createRows, liveSignature, pastSignature } from './sidebar-rows.js';
import { createQuota } from './sidebar-quota.js';
import { createResizer } from './sidebar-resizer.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../lib/projects.js').ProjectGroup} ProjectGroup */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */
/** @typedef {{list: HTMLElement, toggle: HTMLElement, status: HTMLElement, statusKey: string}} GroupParts */

/**
 * @param {object} deps
 * @param {() => void} deps.onNew
 * @param {(sessionId: string) => void} deps.onOpen
 * @param {() => void} deps.onMore
 * @param {(cwd: string|null) => void} deps.onFilter
 * @param {(show: boolean) => void} deps.onShowArchived
 * @param {(item: PastSession, archived: boolean) => void} deps.onArchive
 * @param {(item: PastSession) => void} deps.onDelete
 * @param {(sessionId: string) => void} deps.onRename
 * @param {(sessionId: string) => void} deps.onClose
 * @param {(cwd: string|null) => void} deps.onCleanup the project to clean up, null for every project
 * @param {() => void} deps.onSignOut
 * @param {(theme: string) => void} deps.onTheme
 * @param {(cwd: string) => void} deps.onFold
 * @param {(width: number) => void} deps.onResize the width asked for, which the store keeps within its limits
 * @param {() => void} deps.onResizeEnd the width is final, once a drag ends or after a key
 */
export function createSidebar({
  onNew,
  onOpen,
  onMore,
  onFilter,
  onShowArchived,
  onArchive,
  onDelete,
  onRename,
  onClose,
  onCleanup,
  onSignOut,
  onTheme,
  onFold,
  onResize,
  onResizeEnd,
}) {
  const groups = make('div');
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
  const nav = make('nav', { class: 'sidebar-nav', 'aria-label': 'Sessions' }, groups, empty, more);
  const signOut = make(
    'button',
    { type: 'button', class: 'link-button sign-out', on: { click: () => onSignOut() } },
    'Sign out',
  );
  const brand = make('a', { class: 'wordmark-small brand-link', title: 'Home' });
  // make() takes only outside http links; the home route is a fixed in app address
  brand.setAttribute('href', '#/');
  const themeSelect = /** @type {HTMLSelectElement} */ (
    make('select', {
      class: 'theme-select',
      name: 'theme',
      'aria-label': 'Theme',
      title: 'Theme',
      on: { change: () => onTheme(themeSelect.value) },
    })
  );
  let themesKey = '';
  const cwd = make('span', { class: 'sidebar-cwd' });
  const hostIcon = make('span', { class: 'host-icon', hidden: true });
  const hostName = make('span', { class: 'host-name' });
  const hostLabel = make('span', { class: 'sidebar-host' }, hostIcon, hostName);
  /** @type {import('../lib/host.js').HostLocation|null} */
  let shownLocation = null;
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
  /** @type {Map<string, GroupParts>} */
  const parts = new Map();
  let groupCounter = 0;
  /** @type {string|null} */
  let filterCwd = null;
  more.addEventListener('click', () => onMore());
  archivedToggle.addEventListener('change', () => onShowArchived(archivedToggle.checked));
  filter.addEventListener('change', () => onFilter(filter.value === '' ? null : filter.value));

  const newButton = make(
    'button',
    {
      type: 'button',
      class: 'primary small',
      ...withShortcut('New session', KEYS.pickProject),
      on: { click: () => onNew() },
    },
    icon('plus', ICON_SMALL),
    'New',
  );
  /** @param {string} sessionId */
  const triggerOf = (sessionId) =>
    Array.from(groups.querySelectorAll('button')).find(
      (button) => button.dataset.session === sessionId && button.dataset.menu === 'true',
    ) ?? null;
  const quota = createQuota();
  const resizer = createResizer({ onResize, onResizeEnd });
  const rowMenu = createRowMenu({
    frame: () => root,
    triggerOf,
    onRename,
    onClose,
    onArchive,
    onDelete,
  });
  const rows = createRows({ onOpen, menuTrigger: rowMenu.trigger });

  const root = make(
    'aside',
    { class: 'sidebar', 'aria-label': 'Sidebar' },
    make('div', { class: 'sidebar-head' }, brand, newButton),
    quota.el,
    filterRow,
    tools,
    nav,
    rowMenu.el,
    make(
      'div',
      { class: 'sidebar-foot' },
      make('div', { class: 'foot-row' }, hostLabel, make('span', { class: 'spacer' }), connection),
      make('code', { class: 'sidebar-cwd-wrap' }, cwd),
      make('div', { class: 'foot-row' }, signOut, make('span', { class: 'spacer' }), themeSelect),
    ),
    resizer.el,
  );

  nav.addEventListener('scroll', () => rowMenu.close(false));

  /**
   * @param {ProjectGroup} group
   * @returns {HTMLElement}
   */
  function renderGroup(group) {
    groupCounter += 1;
    const listId = `project-list-${groupCounter}`;
    const list = make('ul', { class: 'session-list', id: listId });
    const status = make('span', { class: 'fold-status' });
    const toggle = make(
      'button',
      {
        type: 'button',
        class: 'project-toggle',
        'aria-expanded': 'true',
        'aria-controls': listId,
        on: { click: () => onFold(group.cwd) },
      },
      icon('chevron', ICON_SMALL),
      icon('folder', ICON_SMALL),
      make('span', { class: 'project-label' }, revealInvisible(group.label)),
      status,
    );
    parts.set(group.cwd, { list, toggle, status, statusKey: '' });
    return make(
      'section',
      { class: 'project-group' },
      make(
        'div',
        { class: 'project-head' },
        make('h2', { class: 'project-heading', title: group.cwd }, toggle),
        iconButton({
          icon: 'broom',
          size: ICON_SMALL,
          label: `Clean up ${revealInvisible(group.label)}`,
          tooltip: 'Clean up…',
          className: 'small group-action',
          onClick: () => onCleanup(group.cwd),
        }),
      ),
      list,
    );
  }

  /**
   * @param {ProjectGroup} group
   * @param {AppState} state
   * @param {string|null} selected
   */
  function updateFold(group, state, selected) {
    const part = /** @type {GroupParts} */ (parts.get(group.cwd));
    const folded = state.folded.includes(group.cwd);
    const holdsSelected =
      group.live.some((session) => session.id === selected) ||
      group.past.some((item) => item.id === selected);
    part.list.hidden = folded;
    part.toggle.setAttribute('aria-expanded', String(!folded));
    part.toggle.className = `project-toggle${folded && holdsSelected ? ' is-current' : ''}`;
    const counts = folded ? foldedStatus(group.live, state.attention) : [];
    const key = counts.map(({ kind, count }) => `${kind}:${count}`).join(' ');
    if (key === part.statusKey) {
      return;
    }
    part.statusKey = key;
    setChildren(
      part.status,
      counts.map(({ kind, count }) =>
        make(
          'span',
          { class: 'fold-count', title: `${count} ${DOT_LABELS[kind]}` },
          make('span', {
            class: withTone(`status-dot dot-${kind}`, DOT_TONES[kind]),
            'aria-hidden': 'true',
          }),
          count > 1 ? String(count) : null,
          make('span', { class: 'sr-only' }, `, ${count} ${DOT_LABELS[kind]}`),
        ),
      ),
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
      sessions: listedSessions(state),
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
      const selected = openSessionId(state);
      filterCwd = state.projectFilter;
      archivedToggle.checked = state.showArchived;
      resizer.update(state.sidebarWidth);
      const choices = themeChoices(state);
      const key = choices.map((theme) => `${theme.id}|${theme.label}`).join('\n');
      if (key !== themesKey) {
        themesKey = key;
        setChildren(
          themeSelect,
          choices.map((theme) => make('option', { value: theme.id }, theme.label)),
        );
      }
      const theme = currentTheme(state);
      themeSelect.value = theme.id;
      brand.textContent = productName(theme);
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
        updateFold(group, state, selected);
        const live = new Map(group.live.map((session) => [`live:${session.id}`, session]));
        const past = new Map(group.past.map((item) => [`past:${item.id}`, item]));
        reconcile(
          /** @type {GroupParts} */ (parts.get(group.cwd)).list,
          [...live.keys(), ...past.keys()],
          (key) => {
            const session = live.get(key);
            return session
              ? liveSignature(session, state, selected, now)
              : pastSignature(/** @type {PastSession} */ (past.get(key)), state, selected, now);
          },
          (key) => {
            const session = live.get(key);
            return session
              ? rows.liveRow(session, state, selected, now)
              : rows.pastRow(/** @type {PastSession} */ (past.get(key)), state, selected, now);
          },
        );
      }
      for (const cwd of parts.keys()) {
        if (!byCwd.has(cwd)) {
          parts.delete(cwd);
        }
      }
      if (focused !== null) {
        restoreFocus(focused);
      }
      rowMenu.sync(state);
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
      const location = hostLocation(state.info, PLATFORM);
      hostLabel.title = hostTitle(state.info, name, location);
      if (location !== shownLocation) {
        shownLocation = location;
        hostIcon.hidden = location === null;
        setChildren(hostIcon, icon(location === 'remote' ? 'server' : 'laptop', ICON_SMALL));
      }
      quota.update(state.quota, now);
      dot.className = withTone('conn-dot', CONNECTION_TONES[state.connection]);
      setChildren(
        /** @type {Element} */ (connection.lastChild),
        CONNECTION_LABELS[state.connection].short,
      );
    },
  };
}
