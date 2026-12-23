import { ICON_MEDIUM, ICON_SMALL } from '../constants.js';
import { revealInvisible } from '../lib/format.js';
import { wrapIndex } from '../lib/listbox.js';
import { isLiveId } from '../lib/selectors.js';
import { iconButton } from './buttons.js';
import { make, setChildren, setCss } from './dom.js';
import { icon } from './icons.js';
import { isPlainKey } from './keyboard.js';
import { dismissOnOutside } from './trap.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */

/**
 * @param {object} deps
 * @param {() => HTMLElement} deps.frame the element the menu is placed inside, read when the menu opens
 * @param {(sessionId: string) => HTMLButtonElement|null} deps.triggerOf the menu button of a row
 * @param {(sessionId: string) => void} deps.onRename
 * @param {(sessionId: string) => void} deps.onClose
 * @param {(item: PastSession, archived: boolean) => void} deps.onArchive
 * @param {(item: PastSession) => void} deps.onDelete
 */
export function createRowMenu({ frame, triggerOf, onRename, onClose, onArchive, onDelete }) {
  const menu = make('div', {
    class: 'row-menu surface',
    role: 'menu',
    'aria-label': 'Session actions',
    hidden: true,
  });
  /** @type {{id: string, archived: boolean|null}|null} archived is null for a live session */
  let menuFor = null;

  /** @param {boolean} refocus */
  function closeMenu(refocus) {
    if (menuFor === null) {
      return;
    }
    const trigger = triggerOf(menuFor.id);
    menuFor = null;
    menu.hidden = true;
    outside.disarm();
    trigger?.setAttribute('aria-expanded', 'false');
    if (refocus) {
      trigger?.focus();
    }
  }

  const outside = dismissOnOutside({
    panels: () => {
      const trigger = menuFor === null ? null : triggerOf(menuFor.id);
      return trigger === null ? [menu] : [menu, trigger];
    },
    onDismiss: () => closeMenu(false),
  });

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
   * A live session can only be renamed or closed: archiving or deleting it would pull it from under the agent.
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
    const offset = trigger.getBoundingClientRect().bottom - frame().getBoundingClientRect().top;
    setCss(menu, '--menu-top', `${offset}px`);
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    outside.arm();
    menu.querySelector('button')?.focus();
  }

  menu.addEventListener('keydown', (event) => {
    if (isPlainKey(event, 'Escape')) {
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

  return {
    el: menu,
    close: closeMenu,

    /**
     * @param {string} sessionId
     * @param {string} title
     * @param {PastSession|null} item null for a live session
     */
    trigger(sessionId, title, item) {
      const button = iconButton({
        icon: 'more',
        size: ICON_MEDIUM,
        label: `Actions for ${revealInvisible(title)}`,
        className: 'small row-menu-button',
        attributes: {
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          'data-session': sessionId,
          'data-menu': 'true',
        },
      });
      button.addEventListener('click', () => {
        if (menuFor?.id === sessionId) {
          closeMenu(true);
        } else {
          openMenu(button, sessionId, item);
        }
      });
      return button;
    },

    /** @param {AppState} state */
    sync(state) {
      if (menuFor === null) {
        return;
      }
      const open = menuFor;
      const stillThere =
        open.archived === null
          ? isLiveId(state, open.id)
          : state.past.items.some(
              (candidate) => candidate.id === open.id && candidate.archived === open.archived,
            );
      const trigger = triggerOf(open.id);
      if (!stillThere || trigger === null) {
        closeMenu(false);
        return;
      }
      trigger.setAttribute('aria-expanded', 'true');
    },
  };
}
