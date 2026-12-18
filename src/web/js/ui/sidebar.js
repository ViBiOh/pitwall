import {
  ICON_MEDIUM,
  ICON_SMALL,
  METER_FULL_PERCENT,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_WIDTH_STEP,
} from '../constants.js';
import {
  MODE_LABELS,
  contextLabel,
  cost,
  meterLevel,
  relativeTime,
  revealInvisible,
} from '../lib/format.js';
import { dotKind, foldedStatus, projectName, projectOptions } from '../lib/projects.js';
import {
  listedSessions,
  modelName,
  openCwd,
  serverProjects,
  sidebarGroups,
} from '../lib/selectors.js';
import { quotaRows, quotaTitle } from '../lib/quota.js';
import { backgroundLabel, queuedLabel } from '../lib/tasks.js';
import { hostLocation, hostTitle } from '../lib/host.js';
import { currentTheme, productName, themeChoices } from '../lib/theme.js';
import { wrapIndex } from '../lib/listbox.js';
import { make, reconcile, setChildren, setCss } from './dom.js';
import { icon } from './icons.js';
import { KEYS, PLATFORM, withShortcut } from './platform.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../lib/projects.js').ProjectGroup} ProjectGroup */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').SessionStatus} SessionStatus */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */
/** @typedef {import('../../../protocol.js').PlanQuota} PlanQuota */
/** @typedef {{list: HTMLElement, toggle: HTMLElement, status: HTMLElement, statusKey: string}} GroupParts */

const CONNECTION_LABELS = {
  connecting: 'Connecting',
  open: 'Connected',
  reconnecting: 'Reconnecting',
  unauthorized: 'Signed out',
  refused: 'Too many tabs',
};

/** @type {Record<Exclude<SessionStatus, 'idle'> | 'unread', string>} */
const DOT_LABELS = {
  failed: 'Failed',
  awaiting: 'Waiting for your approval',
  running: 'Working',
  background: 'Working in the background',
  unread: 'Finished, not read yet',
};

/**
 * @param {SessionSummary} session
 * @param {boolean} unread
 */
function statusDot(session, unread) {
  const kind = dotKind(session, unread);
  if (kind === null) {
    return null;
  }
  return make(
    'span',
    { class: `status-dot dot-${kind}`, title: DOT_LABELS[kind] },
    make('span', { class: 'sr-only' }, DOT_LABELS[kind]),
  );
}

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
  /** @type {{id: string, archived: boolean|null}|null} archived is null for a live session */
  let menuFor = null;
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
  const quota = make('div', {
    class: 'quota',
    role: 'group',
    'aria-label': 'Plan usage limits',
    hidden: true,
  });
  let quotaKey = '';

  let width = SIDEBAR_DEFAULT_WIDTH;
  /** @type {{pointerId: number, startX: number, startWidth: number}|null} */
  let drag = null;
  /** @type {Record<string, number>} */
  const steps = { ArrowLeft: -SIDEBAR_WIDTH_STEP, ArrowRight: SIDEBAR_WIDTH_STEP };
  const resizer = make('div', {
    class: 'sidebar-resizer',
    role: 'separator',
    tabindex: '0',
    'aria-label': 'Resize sidebar',
    'aria-orientation': 'vertical',
    'aria-valuemin': String(SIDEBAR_MIN_WIDTH),
    'aria-valuemax': String(SIDEBAR_MAX_WIDTH),
    on: {
      pointerdown: (event) => {
        const pointer = /** @type {PointerEvent} */ (event);
        if (pointer.button !== 0) {
          return;
        }
        resizer.setPointerCapture(pointer.pointerId);
        drag = { pointerId: pointer.pointerId, startX: pointer.clientX, startWidth: width };
        resizer.classList.add('is-dragging');
      },
      pointermove: (event) => {
        const pointer = /** @type {PointerEvent} */ (event);
        if (drag?.pointerId === pointer.pointerId) {
          onResize(drag.startWidth + pointer.clientX - drag.startX);
        }
      },
      // Follows pointerup and pointercancel alike, since the handle holds the capture
      lostpointercapture: () => {
        if (drag === null) {
          return;
        }
        drag = null;
        resizer.classList.remove('is-dragging');
        onResizeEnd();
      },
      keydown: (event) => {
        const { key, altKey, ctrlKey, metaKey } = /** @type {KeyboardEvent} */ (event);
        // Alt with an arrow is the browser's Back and Forward
        if (key in steps && !altKey && !ctrlKey && !metaKey) {
          event.preventDefault();
          onResize(width + steps[key]);
          onResizeEnd();
        }
      },
      dblclick: () => {
        onResize(SIDEBAR_DEFAULT_WIDTH);
        onResizeEnd();
      },
    },
  });

  const root = make(
    'aside',
    { class: 'sidebar', 'aria-label': 'Sidebar' },
    make('div', { class: 'sidebar-head' }, brand, newButton),
    quota,
    filterRow,
    tools,
    nav,
    menu,
    make(
      'div',
      { class: 'sidebar-foot' },
      make('div', { class: 'foot-row' }, hostLabel, make('span', { class: 'spacer' }), connection),
      make('code', { class: 'sidebar-cwd-wrap' }, cwd),
      make('div', { class: 'foot-row' }, signOut, make('span', { class: 'spacer' }), themeSelect),
    ),
    resizer,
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
   * A live session can only be renamed or closed: archiving or deleting it would pull it from under Claude Code.
   * @param {HTMLElement} trigger
   * @param {string} sessionId
   * @param {PastSession|null} item null for a live session
   */
  function openMenu(trigger, sessionId, item) {
    closeMenu(false);
    menuFor = { id: sessionId, archived: item?.archived ?? null };
    setChildren(
      menu,
      menuItem('edit', 'Rename', () => onRename(sessionId)),
      item === null
        ? menuItem('x', 'Close', () => onClose(sessionId))
        : [
            menuItem(
              item.archived ? 'unarchive' : 'archive',
              item.archived ? 'Unarchive' : 'Archive',
              () => onArchive(item, !item.archived),
            ),
            menuItem('trash', 'Delete…', () => onDelete(item), true),
          ],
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
      ArrowDown: wrapIndex(current, 1, items.length),
      ArrowUp: wrapIndex(current, -1, items.length),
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
    const stillThere =
      open.archived === null
        ? state.sessions.some((session) => session.id === open.id)
        : state.past.items.some(
            (candidate) => candidate.id === open.id && candidate.archived === open.archived,
          );
    const trigger = triggerOf(open.id);
    if (!stillThere || trigger === null) {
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
    const unread = state.attention.includes(session.id);
    return make(
      'li',
      { class: 'session-row' },
      make(
        'button',
        {
          type: 'button',
          class: [
            'row-button session-card',
            unread && 'is-unread',
            session.status === 'awaiting' && 'is-awaiting',
          ]
            .filter(Boolean)
            .join(' '),
          'aria-current': session.id === selected ? 'page' : false,
          'data-session': session.id,
          on: { click: () => onOpen(session.id) },
        },
        make(
          'span',
          { class: 'card-head' },
          statusDot(session, unread),
          make(
            'span',
            { class: 'row-title', title: revealInvisible(session.title) },
            revealInvisible(session.title),
            // An idle unread card says so through its dot; the others only show it in bold
            unread && session.status !== 'idle'
              ? make('span', { class: 'sr-only' }, ', unread')
              : null,
          ),
          session.queued > 0
            ? make(
                'span',
                { class: 'bg-marker queued-marker', title: queuedLabel(session.queued) },
                icon('clock', ICON_SMALL),
                session.queued,
                make('span', { class: 'sr-only' }, ' queued'),
              )
            : null,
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
        ...liveDetails(session, state),
      ),
      menuTrigger(session.id, session.title, null),
    );
  }

  /**
   * @param {SessionSummary} session
   * @param {AppState} state
   * @returns {HTMLElement[]}
   */
  function liveDetails(session, state) {
    const model = modelName(state, session);
    const usage = session.context;
    const turns = `${session.turns} ${session.turns === 1 ? 'turn' : 'turns'}`;
    return [
      make(
        'span',
        { class: 'card-meta' },
        model === null ? null : make('span', null, revealInvisible(model)),
        make('span', null, MODE_LABELS[session.permissionMode] ?? session.permissionMode),
        branchLabel(session.gitBranch),
      ),
      make(
        'span',
        { class: 'card-meta' },
        usage === null ? null : contextGauge(usage),
        session.costUsd === null ? null : make('span', null, cost(session.costUsd)),
        make('span', null, turns),
      ),
    ];
  }

  /**
   * @param {PlanQuota|null} plan
   * @param {number} now
   */
  function updateQuota(plan, now) {
    const rows = plan === null ? [] : quotaRows(plan, now);
    const title = plan === null ? '' : quotaTitle(plan, now);
    const key = JSON.stringify([rows, title]);
    if (key === quotaKey) {
      return;
    }
    quotaKey = key;
    quota.hidden = rows.length === 0;
    quota.title = title;
    setChildren(
      quota,
      rows.map((row) =>
        make(
          'div',
          { class: 'quota-row' },
          make('span', { class: 'quota-label' }, row.label),
          make('progress', {
            class: 'meter quota-meter',
            max: String(METER_FULL_PERCENT),
            value: String(Math.min(row.percent, METER_FULL_PERCENT)),
            'data-level': row.level,
            'aria-label': row.description,
          }),
          make('span', { class: 'quota-percent' }, `${row.percent}%`),
          // Kept when empty so the columns of the rows stay aligned
          make(
            'span',
            { class: 'quota-left' },
            ...(row.left === null ? [] : [icon('hourglass', ICON_SMALL), row.left]),
          ),
        ),
      ),
    );
  }

  /** @param {import('../../../protocol.js').ContextUsage} usage */
  function contextGauge(usage) {
    const label = contextLabel(usage);
    return make(
      'span',
      { class: 'card-context', title: label },
      make('progress', {
        class: 'meter context-meter',
        max: String(METER_FULL_PERCENT),
        value: String(Math.min(usage.percentage, METER_FULL_PERCENT)),
        'data-level': meterLevel(usage.percentage),
        'aria-label': label,
      }),
    );
  }

  /**
   * @param {PastSession} item
   * @returns {HTMLElement[]}
   */
  function pastDetails(item) {
    if (!item.archived && item.gitBranch === null) {
      return [];
    }
    return [
      make(
        'span',
        { class: 'card-meta' },
        item.archived ? make('span', { class: 'chip' }, 'archived') : null,
        branchLabel(item.gitBranch),
      ),
    ];
  }

  /** @param {string|null} branch */
  function branchLabel(branch) {
    return branch === null
      ? null
      : make(
          'span',
          { class: 'card-branch', title: branch },
          icon('branch', ICON_SMALL),
          make('span', null, revealInvisible(branch)),
        );
  }

  /**
   * @param {PastSession} item
   * @param {string|null} selected
   * @param {number} now
   */
  function pastRow(item, selected, now) {
    return make(
      'li',
      { class: item.archived ? 'session-row is-archived' : 'session-row' },
      make(
        'button',
        {
          type: 'button',
          class: 'row-button row-muted session-card',
          'aria-current': item.id === selected ? 'page' : false,
          'data-session': item.id,
          on: { click: () => onOpen(item.id) },
        },
        make(
          'span',
          { class: 'card-head' },
          make(
            'span',
            { class: 'row-title', title: revealInvisible(item.title) },
            revealInvisible(item.title),
          ),
          make('span', { class: 'row-meta' }, relativeTime(item.lastModified, now)),
        ),
        ...pastDetails(item),
      ),
      menuTrigger(item.id, item.title, item),
    );
  }

  /**
   * @param {string} sessionId
   * @param {string} title
   * @param {PastSession|null} item null for a live session
   */
  function menuTrigger(sessionId, title, item) {
    const trigger = make(
      'button',
      {
        type: 'button',
        class: 'icon-button small row-menu-button',
        'aria-label': `Actions for ${revealInvisible(title)}`,
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'data-session': sessionId,
        'data-menu': 'true',
      },
      icon('more', ICON_MEDIUM),
    );
    trigger.addEventListener('click', () => {
      if (menuFor?.id === sessionId) {
        closeMenu(true);
      } else {
        openMenu(trigger, sessionId, item);
      }
    });
    return trigger;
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
      session.queued,
      session.backgroundTasks,
      relativeTime(session.lastActivityAt, now),
      session.id === selected,
      state.attention.includes(session.id),
      modelName(state, session),
      session.permissionMode,
      session.gitBranch,
      session.context?.percentage,
      session.context?.totalTokens,
      session.costUsd,
      session.turns,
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
          make('span', { class: `status-dot dot-${kind}`, 'aria-hidden': 'true' }),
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
      const selected = state.route.view === 'session' ? state.route.id : null;
      filterCwd = state.projectFilter;
      archivedToggle.checked = state.showArchived;
      width = state.sidebarWidth;
      resizer.setAttribute('aria-valuenow', String(width));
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
      for (const cwd of parts.keys()) {
        if (!byCwd.has(cwd)) {
          parts.delete(cwd);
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
      const location = hostLocation(state.info, PLATFORM);
      hostLabel.title = hostTitle(state.info, name, location);
      if (location !== shownLocation) {
        shownLocation = location;
        hostIcon.hidden = location === null;
        setChildren(hostIcon, icon(location === 'remote' ? 'server' : 'laptop', ICON_SMALL));
      }
      updateQuota(state.quota, now);
      dot.className = `conn-dot conn-${state.connection}`;
      setChildren(
        /** @type {Element} */ (connection.lastChild),
        CONNECTION_LABELS[state.connection],
      );
    },
  };
}
