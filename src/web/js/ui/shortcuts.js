import { ICON_LARGE } from '../constants.js';
import { resolveKey } from '../lib/keymap.js';
import { make } from './dom.js';
import { icon } from './icons.js';
import { IS_APPLE } from './platform.js';
import { closeOnBackdrop } from './trap.js';

/** @typedef {import('../lib/keymap.js').Command} Command */
/** @typedef {import('../lib/keymap.js').KeyContext} KeyContext */

const ALT = IS_APPLE ? '⌥' : 'Alt+';
const SHIFT = IS_APPLE ? '⇧' : 'Shift+';
const PASTE = IS_APPLE ? '⌘V' : 'Ctrl+V';

/** @type {[string, string][]} */
const SHORTCUTS = [
  ['Enter', 'Send message (queued while Claude is working)'],
  ['Shift+Enter', 'New line'],
  ['Esc', 'Interrupt Claude, or close this panel'],
  [`${ALT}A`, 'Allow once, while a request waits'],
  [`${ALT}S`, 'Allow for this session, while a request waits'],
  [`${ALT}D`, 'Deny, while a request waits'],
  [
    `${ALT}N`,
    'New session in the current or last used project (in the message box: when it is empty)',
  ],
  [`${ALT}${SHIFT}N`, 'New session in a chosen directory (in the message box: when it is empty)'],
  [PASTE, 'Paste a screenshot or image into the message'],
  [`${ALT}L`, 'Show or hide the activity panel (in the message box: when it is empty)'],
  [`${ALT}↑ / ${ALT}↓`, 'Previous or next session'],
  [IS_APPLE ? '⌘K / ⌥K' : `${ALT}K`, 'Go to any session by title or project'],
  ['↑ / ↓', 'In an empty message box: your earlier messages in this session'],
  ['/', 'Focus the message box'],
  ['?', 'Show this panel'],
];

/**
 * @param {{onClose: () => void}} deps
 */
export function createHelp({ onClose }) {
  const closeButton = make(
    'button',
    { type: 'button', class: 'icon-button', 'aria-label': 'Close' },
    icon('x', ICON_LARGE),
  );
  const panel = make(
    'div',
    { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Keyboard shortcuts' },
    make('div', { class: 'dialog-head' }, make('h2', null, 'Keyboard shortcuts'), closeButton),
    make(
      'table',
      { class: 'shortcuts' },
      make(
        'tbody',
        null,
        SHORTCUTS.map(([keys, label]) =>
          make(
            'tr',
            null,
            make('th', null, make('span', { class: 'kbd' }, keys)),
            make('td', null, label),
          ),
        ),
      ),
    ),
  );
  const root = make('div', { class: 'overlay', hidden: true }, panel);
  closeButton.addEventListener('click', () => onClose());
  closeOnBackdrop(root, onClose);
  return {
    el: root,
    /** @param {boolean} open */
    update(open) {
      const wasHidden = root.hidden;
      root.hidden = !open;
      if (open && wasHidden) {
        closeButton.focus();
      }
    },
  };
}

/**
 * @param {object} deps
 * @param {(event: KeyboardEvent) => KeyContext} deps.getContext
 * @param {(command: Command) => void} deps.onCommand
 * @returns {() => void} uninstall
 */
export function installKeyboard({ getContext, onCommand }) {
  /** @param {KeyboardEvent} event */
  const listener = (event) => {
    const resolved = resolveKey(event, getContext(event));
    if (resolved === null) {
      return;
    }
    if (resolved.prevent) {
      event.preventDefault();
    }
    onCommand(resolved.command);
  };
  document.addEventListener('keydown', listener);
  return () => document.removeEventListener('keydown', listener);
}
