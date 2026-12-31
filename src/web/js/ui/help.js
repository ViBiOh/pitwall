import { make } from './dom.js';
import { createDialog } from './overlay.js';
import { ALLOW_KEYS, ALT, CLOSE_KEYS, DELETE_KEYS, IS_APPLE, KEYS, NEW_KEYS } from './platform.js';

const SHIFT = IS_APPLE ? '⇧' : 'Shift+';
const PASTE = IS_APPLE ? '⌘V' : 'Ctrl+V';

/** @type {[string, string][]} */
const SHORTCUTS = [
  [KEYS.send.label, 'Send message (queued while the agent is working)'],
  [
    KEYS.sendNow.label,
    'In the message box: send now, with every queued message, without waiting for the agent to finish',
  ],
  ['Shift+Enter', 'New line'],
  [KEYS.escape.label, 'Interrupt the agent, or close this panel'],
  [ALLOW_KEYS, 'Allow once, while a request waits'],
  [`${ALT}S`, 'Allow for this session, while a request waits'],
  [`${ALT}D`, 'Deny, while a request waits'],
  [
    KEYS.pickProject.label,
    'New session: choose its project, the current one first (in the message box: when it is empty)',
  ],
  [
    `${ALT}${SHIFT}N`,
    'New session in the current or last used project (in the message box: when it is empty)',
  ],
  [NEW_KEYS, 'New session: choose its project, in the installed app'],
  [PASTE, 'Paste an image or a file into the message'],
  [KEYS.activity.label, 'Show or hide the activity panel (in the message box: when it is empty)'],
  [`${ALT}↑ / ${ALT}↓`, 'Previous or next session'],
  [IS_APPLE ? '⌘K / ⌥K' : `${ALT}K`, 'Go to any session by title or project'],
  [
    CLOSE_KEYS,
    'Close the session on screen, in the installed app (asks first while the agent works)',
  ],
  [
    DELETE_KEYS,
    'Delete the session on screen, closing it if live, in the installed app (asks first)',
  ],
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
  const dialog = createDialog({
    name: 'help',
    title: 'Keyboard shortcuts',
    onClose,
    fallbackFocus,
    children: [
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
    ],
  });
  return {
    el: dialog.el,
    /** @param {boolean} open */
    update(open) {
      if (dialog.toggle(open) === 'opened') {
        dialog.closeButton?.focus();
      }
    },
  };
}
