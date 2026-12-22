import { beforeEach } from 'node:test';

import { pastSession, summary } from '../helpers/wire-events.js';
import { all, fakeEvent, installDom, one } from './dom.js';
import { listState } from './state.js';

installDom();
const { createSidebar } = await import('../../../src/web/js/ui/sidebar.js');

/** @typedef {import('../../../src/protocol.js').PastSession} PastSession */
/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */

export const PAST = pastSession({ id: 'p1', title: 'Fix the flaky test', cwd: '/work/app' });
export const ARCHIVED = pastSession({
  id: 'p2',
  title: 'Old idea',
  cwd: '/work/app',
  archived: true,
});
export const OTHER = pastSession({ id: 'p3', title: 'Other project', cwd: '/work/other' });

/** @type {ReturnType<typeof createSidebar>} */
export let sidebar;
/** @type {string[]} */
export let calls;

/**
 * @param {PastSession[]} items
 * @param {Action[]} [extra]
 */
export function stateOf(items, extra = []) {
  return listState({
    sessions: [summary({ id: 's1', cwd: '/work/app', title: 'Live one' })],
    items,
    extra,
    archived: extra.some((action) => action.type === 'archived/changed'),
  });
}

/** @param {PastSession[]} items @param {Action[]} [extra] */
export function show(items, extra = []) {
  sidebar.update(stateOf(items, extra), 0);
}

export const triggers = () => all(sidebar.el, '.row-menu-button');
export const trigger = (/** @type {string} */ sessionId) =>
  triggers().find((button) => button.dataset.session === sessionId);
export const menu = () => one(sidebar.el, '.row-menu');
export const items = () => all(menu(), 'button');
/** @param {string} sessionId */
export const openMenu = (sessionId) => trigger(sessionId).click();

/** @param {string} key */
export const pressInMenu = (key) => {
  const event = fakeEvent('keydown', { key, stopPropagation: () => calls.push('stopped') });
  menu().dispatchEvent(event);
  return event;
};

export function setupSidebar() {
  beforeEach(() => {
    installDom();
    calls = [];
    sidebar = createSidebar({
      onNew: () => {},
      onOpen: (sessionId) => calls.push(`open ${sessionId}`),
      onMore: () => {},
      onFilter: () => {},
      onShowArchived: (show) => calls.push(`archived ${show}`),
      onArchive: (item, archived) => calls.push(`${archived ? 'archive' : 'unarchive'} ${item.id}`),
      onDelete: (item) => calls.push(`delete ${item.id}`),
      onRename: (sessionId) => calls.push(`rename ${sessionId}`),
      onClose: (sessionId) => calls.push(`close ${sessionId}`),
      onCleanup: (cwd) => calls.push(`cleanup ${cwd}`),
      onSignOut: () => calls.push('sign out'),
      onTheme: (theme) => calls.push(`theme ${theme}`),
      onFold: (cwd) => calls.push(`fold ${cwd}`),
      onResize: (width) => calls.push(`resize ${width}`),
      onResizeEnd: () => calls.push('resize end'),
    });
    show([PAST, ARCHIVED, OTHER]);
  });
}
