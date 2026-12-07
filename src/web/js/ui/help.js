import { make } from './dom.js';
import { createOverlay, dialogHead } from './overlay.js';
import { IS_APPLE } from './platform.js';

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
    'New session: choose its project, the current one first (in the message box: when it is empty)',
  ],
  [
    `${ALT}${SHIFT}N`,
    'New session in the current or last used project (in the message box: when it is empty)',
  ],
  [PASTE, 'Paste a screenshot or image into the message'],
  [`${ALT}L`, 'Show or hide the activity panel (in the message box: when it is empty)'],
  [`${ALT}↑ / ${ALT}↓`, 'Previous or next session'],
  [IS_APPLE ? '⌘K / ⌥K' : `${ALT}K`, 'Go to any session by title or project'],
  ['↑ / ↓', 'In an empty message box: your earlier messages in this session'],
  ['/', 'Focus the message box'],
  ['?', 'Show this panel'],
];

/**
 * @param {object} deps
 * @param {() => void} deps.onClose
 * @param {() => void} deps.fallbackFocus takes the focus when the control that opened the help is gone
 */
export function createHelp({ onClose, fallbackFocus }) {
  const head = dialogHead({ title: 'Keyboard shortcuts', onClose });
  const panel = make(
    'div',
    { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Keyboard shortcuts' },
    head.el,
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
  const overlay = createOverlay({ panel, onClose, fallbackFocus });
  return {
    el: overlay.el,
    /** @param {boolean} open */
    update(open) {
      if (overlay.toggle(open) === 'opened') {
        head.closeButton.focus();
      }
    },
  };
}
