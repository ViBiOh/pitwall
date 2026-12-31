import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveKey } from '../../src/web/js/lib/keymap.js';

const KEY = {
  key: '',
  code: '',
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
};
const CTX = {
  inComposer: false,
  composerEmpty: false,
  inEditable: false,
  overlayOpen: false,
  modalOpen: false,
  justComposed: false,
  busy: false,
  liveSession: false,
  sessionOnScreen: false,
  standalone: false,
  interruptible: true,
  pending: null,
};
const PENDING = { allow: true, allowSession: true };
const BLOCKED = { allow: false, allowSession: false };

describe('resolveKey', () => {
  const cases = {
    'Enter in the composer sends': [
      { key: 'Enter' },
      { inComposer: true },
      { command: 'send', prevent: true },
    ],
    'Shift+Enter in the composer inserts a newline': [
      { key: 'Enter', shiftKey: true },
      { inComposer: true },
      { command: 'newline', prevent: false },
    ],
    'Enter while composing does nothing': [
      { key: 'Enter', isComposing: true },
      { inComposer: true },
      null,
    ],
    'Enter outside the composer does nothing': [{ key: 'Enter' }, {}, null],
    'Ctrl+Enter in the composer sends now': [
      { key: 'Enter', ctrlKey: true },
      { inComposer: true },
      { command: 'sendNow', prevent: true },
    ],
    'Ctrl+Enter outside the composer does nothing': [{ key: 'Enter', ctrlKey: true }, {}, null],
    'Ctrl+Enter that ends a composition does nothing': [
      { key: 'Enter', ctrlKey: true },
      { inComposer: true, justComposed: true },
      null,
    ],
    'held Ctrl+Enter in the composer does not repeat': [
      { key: 'Enter', ctrlKey: true, repeat: true },
      { inComposer: true },
      null,
    ],
    'Esc closes an overlay first': [
      { key: 'Escape' },
      { overlayOpen: true, busy: true },
      { command: 'close', prevent: true },
    ],
    'Esc interrupts a busy session': [
      { key: 'Escape' },
      { busy: true },
      { command: 'interrupt', prevent: true },
    ],
    'Esc while idle does nothing': [{ key: 'Escape' }, {}, null],
    'Esc in a control that owns it does not interrupt': [
      { key: 'Escape' },
      { busy: true, interruptible: false },
      null,
    ],
    'Esc still closes an overlay when focus is elsewhere': [
      { key: 'Escape' },
      { overlayOpen: true, interruptible: false },
      { command: 'close', prevent: true },
    ],
    'Esc while composing does nothing': [
      { key: 'Escape', isComposing: true },
      { busy: true },
      null,
    ],
    'Cmd+Enter allows once': [
      { key: 'Enter', code: 'Enter', metaKey: true },
      { pending: PENDING },
      { command: 'allow', prevent: true },
    ],
    'Ctrl+Enter allows once': [
      { key: 'Enter', code: 'Enter', ctrlKey: true },
      { pending: PENDING },
      { command: 'allow', prevent: true },
    ],
    'Cmd+Enter in the composer allows once while a request waits': [
      { key: 'Enter', code: 'Enter', metaKey: true },
      { pending: PENDING, inEditable: true, inComposer: true },
      { command: 'allow', prevent: true },
    ],
    'Cmd+Enter without a pending request sends now from the composer': [
      { key: 'Enter', code: 'Enter', metaKey: true },
      { inEditable: true, inComposer: true },
      { command: 'sendNow', prevent: true },
    ],
    'Cmd+Enter in the composer never sends while a card it cannot approve waits': [
      { key: 'Enter', code: 'Enter', metaKey: true },
      { pending: BLOCKED, inEditable: true, inComposer: true },
      null,
    ],
    'Cmd+Enter is blocked when the card is not approvable': [
      { key: 'Enter', code: 'Enter', metaKey: true },
      { pending: BLOCKED },
      null,
    ],
    'held Cmd+Enter does not repeat': [
      { key: 'Enter', code: 'Enter', metaKey: true, repeat: true },
      { pending: PENDING },
      null,
    ],
    'Cmd+Shift+Enter does nothing': [
      { key: 'Enter', code: 'Enter', metaKey: true, shiftKey: true },
      { pending: PENDING },
      null,
    ],
    'Cmd+Enter while composing does nothing': [
      { key: 'Enter', code: 'Enter', metaKey: true, isComposing: true },
      { pending: PENDING },
      null,
    ],
    'Alt+A does nothing': [{ code: 'KeyA', key: 'a', altKey: true }, { pending: PENDING }, null],
    'Alt+S allows for the session': [
      { code: 'KeyS', altKey: true },
      { pending: PENDING },
      { command: 'allowSession', prevent: true },
    ],
    'Alt+S needs a single rule': [
      { code: 'KeyS', altKey: true },
      { pending: { ...PENDING, allowSession: false } },
      null,
    ],
    'Alt+S is blocked when the card is not approvable': [
      { code: 'KeyS', altKey: true },
      { pending: BLOCKED },
      null,
    ],
    'Alt+D denies even when approval is blocked': [
      { code: 'KeyD', altKey: true },
      { pending: BLOCKED },
      { command: 'deny', prevent: true },
    ],
    'Alt+D without a pending request': [{ code: 'KeyD', altKey: true }, {}, null],
    'Alt+N opens the project picker anywhere': [
      { code: 'KeyN', altKey: true },
      { inEditable: true },
      { command: 'pickProject', prevent: true },
    ],
    'Alt+Shift+N starts a session in the current project anywhere': [
      { code: 'KeyN', altKey: true, shiftKey: true },
      { inEditable: true },
      { command: 'newSession', prevent: true },
    ],
    'Alt+Shift+N is blocked where the key types text': [
      { code: 'KeyN', key: 'Ñ', altKey: true, shiftKey: true },
      { inEditable: true },
      null,
    ],
    'Alt+L toggles the activity panel anywhere': [
      { code: 'KeyL', altKey: true },
      { inEditable: true },
      { command: 'activity', prevent: true },
    ],
    'Alt+Up goes to the previous session': [
      { code: 'ArrowUp', altKey: true },
      {},
      { command: 'previousSession', prevent: true },
    ],
    'Alt+Down goes to the next session': [
      { code: 'ArrowDown', altKey: true },
      {},
      { command: 'nextSession', prevent: true },
    ],
    'Alt+K opens the switcher outside a text field': [
      { code: 'KeyK', altKey: true },
      {},
      { command: 'quickSwitch', prevent: true },
    ],
    'Alt+K opens the switcher from a message being written': [
      { key: 'k', code: 'KeyK', altKey: true },
      { inComposer: true, inEditable: true },
      { command: 'quickSwitch', prevent: true },
    ],
    'Option+K opens the switcher from a message being written on macOS': [
      { key: '˚', code: 'KeyK', altKey: true },
      { inComposer: true, inEditable: true },
      { command: 'quickSwitch', prevent: true },
    ],
    'Option+K types its character in another text field on macOS': [
      { key: '˚', code: 'KeyK', altKey: true },
      { inEditable: true },
      null,
    ],
    'Cmd+K opens the switcher, even from a message being written': [
      { key: 'k', code: 'KeyK', metaKey: true },
      { inComposer: true, inEditable: true },
      { command: 'quickSwitch', prevent: true },
    ],
    'Cmd+K held down opens the switcher once': [
      { key: 'k', code: 'KeyK', metaKey: true, repeat: true },
      {},
      null,
    ],
    'Cmd+Shift+K is left to the browser': [
      { key: 'k', code: 'KeyK', metaKey: true, shiftKey: true },
      {},
      null,
    ],
    'Ctrl+K is left to the browser': [{ key: 'k', code: 'KeyK', ctrlKey: true }, {}, null],
    'Cmd+W in the installed app closes the live session on screen': [
      { key: 'w', code: 'KeyW', metaKey: true },
      { standalone: true, liveSession: true, inComposer: true },
      { command: 'closeSession', prevent: true },
    ],
    'Ctrl+W in the installed app closes the live session on screen': [
      { key: 'w', code: 'KeyW', ctrlKey: true },
      { standalone: true, liveSession: true },
      { command: 'closeSession', prevent: true },
    ],
    'Cmd+W in a browser tab is left to the browser': [
      { key: 'w', code: 'KeyW', metaKey: true },
      { liveSession: true },
      null,
    ],
    'Cmd+W without a live session on screen closes the window': [
      { key: 'w', code: 'KeyW', metaKey: true },
      { standalone: true },
      null,
    ],
    'Cmd+W held down closes one session only': [
      { key: 'w', code: 'KeyW', metaKey: true, repeat: true },
      { standalone: true, liveSession: true },
      null,
    ],
    'Cmd+T in the installed app opens a new session': [
      { key: 't', code: 'KeyT', metaKey: true },
      { standalone: true, inComposer: true },
      { command: 'pickProject', prevent: true },
    ],
    'Ctrl+T in the installed app opens a new session': [
      { key: 't', code: 'KeyT', ctrlKey: true },
      { standalone: true },
      { command: 'pickProject', prevent: true },
    ],
    'Cmd+T in a browser tab is left to the browser': [
      { key: 't', code: 'KeyT', metaKey: true },
      {},
      null,
    ],
    'Cmd+T held down opens one picker': [
      { key: 't', code: 'KeyT', metaKey: true, repeat: true },
      { standalone: true },
      null,
    ],
    'Cmd+Shift+T is left to the browser': [
      { key: 't', code: 'KeyT', metaKey: true, shiftKey: true },
      { standalone: true },
      null,
    ],
    'Cmd+D in the installed app deletes the session on screen': [
      { key: 'd', code: 'KeyD', metaKey: true },
      { standalone: true, sessionOnScreen: true, inComposer: true },
      { command: 'deleteSession', prevent: true },
    ],
    'Ctrl+D in the installed app deletes the session on screen': [
      { key: 'd', code: 'KeyD', ctrlKey: true },
      { standalone: true, sessionOnScreen: true },
      { command: 'deleteSession', prevent: true },
    ],
    'Cmd+D in a browser tab is left to the browser': [
      { key: 'd', code: 'KeyD', metaKey: true },
      { sessionOnScreen: true },
      null,
    ],
    'Cmd+D without a session on screen does nothing': [
      { key: 'd', code: 'KeyD', metaKey: true },
      { standalone: true },
      null,
    ],
    'Cmd+D over an open overlay does nothing': [
      { key: 'd', code: 'KeyD', metaKey: true },
      { standalone: true, sessionOnScreen: true, overlayOpen: true },
      null,
    ],
    'Cmd+D held down asks once': [
      { key: 'd', code: 'KeyD', metaKey: true, repeat: true },
      { standalone: true, sessionOnScreen: true },
      null,
    ],
    'Cmd+Alt+D is not the delete shortcut': [
      { key: 'd', code: 'KeyD', metaKey: true, altKey: true },
      { standalone: true, sessionOnScreen: true },
      null,
    ],
    'Cmd+Shift+W is left to the browser': [
      { key: 'w', code: 'KeyW', metaKey: true, shiftKey: true },
      { standalone: true, liveSession: true },
      null,
    ],
    'Cmd with another key is left to the browser': [
      { key: 'l', code: 'KeyL', metaKey: true },
      {},
      null,
    ],
    'Alt with an unknown key does nothing': [
      { code: 'KeyZ', altKey: true },
      { pending: PENDING },
      null,
    ],
    'Ctrl+Alt+S does nothing': [
      { code: 'KeyS', altKey: true, ctrlKey: true },
      { pending: PENDING },
      null,
    ],
    'Alt+S while composing does nothing': [
      { code: 'KeyS', altKey: true, isComposing: true },
      { pending: PENDING },
      null,
    ],
    'held Alt+S does not repeat': [
      { code: 'KeyS', key: 's', altKey: true, repeat: true },
      { pending: PENDING },
      null,
    ],
    'held Alt+D does not repeat': [
      { code: 'KeyD', key: 'd', altKey: true, repeat: true },
      { pending: PENDING },
      null,
    ],
    'Alt+S with the IME key code does nothing': [
      { code: 'KeyS', key: 's', altKey: true, keyCode: 229 },
      { pending: PENDING },
      null,
    ],
    'Alt+S in a text field that would type a character does nothing': [
      { code: 'KeyS', key: 'ß', altKey: true },
      { pending: PENDING, inEditable: true },
      null,
    ],
    'Alt+S after a dead key in a text field does nothing': [
      { code: 'KeyS', key: 'Dead', altKey: true },
      { pending: PENDING, inEditable: true },
      null,
    ],
    'Alt+S in a text field that types nothing allows for the session': [
      { code: 'KeyS', key: 's', altKey: true },
      { pending: PENDING, inEditable: true },
      { command: 'allowSession', prevent: true },
    ],
    'Alt+A in the composer types the letter while a request waits': [
      { code: 'KeyA', key: 'å', altKey: true },
      { pending: PENDING, inEditable: true, inComposer: true },
      null,
    ],
    'Alt+S in the composer allows for the session while a request waits': [
      { code: 'KeyS', key: 'ß', altKey: true },
      { pending: PENDING, inEditable: true, inComposer: true },
      { command: 'allowSession', prevent: true },
    ],
    'Alt+D in the composer denies while a request waits': [
      { code: 'KeyD', key: '∂', altKey: true },
      { pending: BLOCKED, inEditable: true, inComposer: true },
      { command: 'deny', prevent: true },
    ],
    'Alt+A in the composer types the letter without a request': [
      { code: 'KeyA', key: 'å', altKey: true },
      { inEditable: true, inComposer: true },
      null,
    ],
    'Alt+N in an empty composer opens the picker': [
      { code: 'KeyN', key: 'Dead', altKey: true },
      { inEditable: true, inComposer: true, composerEmpty: true },
      { command: 'pickProject', prevent: true },
    ],
    'Alt+N in a composer with text types the character': [
      { code: 'KeyN', key: 'Dead', altKey: true },
      { inEditable: true, inComposer: true },
      null,
    ],
    'Alt+Shift+N in an empty composer starts a session': [
      { code: 'KeyN', key: 'Ñ', altKey: true, shiftKey: true },
      { inEditable: true, inComposer: true, composerEmpty: true },
      { command: 'newSession', prevent: true },
    ],
    'Alt+L in an empty composer toggles the activity panel': [
      { code: 'KeyL', key: '¬', altKey: true },
      { inEditable: true, inComposer: true, composerEmpty: true },
      { command: 'activity', prevent: true },
    ],
    'Alt+L in a composer with text types the character': [
      { code: 'KeyL', key: '¬', altKey: true },
      { inEditable: true, inComposer: true },
      null,
    ],
    'Alt+N in another text field types the character even when the composer is empty': [
      { code: 'KeyN', key: 'Dead', altKey: true },
      { inEditable: true, composerEmpty: true },
      null,
    ],
    'Enter right after a composition ends does nothing': [
      { key: 'Enter' },
      { inComposer: true, justComposed: true },
      null,
    ],
    'Enter with the IME key code does nothing': [
      { key: 'Enter', keyCode: 229 },
      { inComposer: true },
      null,
    ],
    'held Enter does not send again': [{ key: 'Enter', repeat: true }, { inComposer: true }, null],
    'slash focuses the composer': [{ key: '/' }, {}, { command: 'focusComposer', prevent: true }],
    'slash inside an editable field is typed': [{ key: '/' }, { inEditable: true }, null],
    'question mark opens help': [
      { key: '?', shiftKey: true },
      {},
      { command: 'help', prevent: true },
    ],
    'question mark inside an editable field is typed': [{ key: '?' }, { inEditable: true }, null],
    'question mark leaves a modal overlay alone': [
      { key: '?', shiftKey: true },
      { modalOpen: true, overlayOpen: true },
      null,
    ],
    'Alt+N leaves a modal overlay alone': [
      { key: 'n', code: 'KeyN', altKey: true },
      { modalOpen: true, overlayOpen: true },
      null,
    ],
    'Alt+L leaves a modal overlay alone': [
      { key: 'l', code: 'KeyL', altKey: true },
      { modalOpen: true, overlayOpen: true },
      null,
    ],
    'Alt+Down leaves a modal overlay alone': [
      { key: 'ArrowDown', code: 'ArrowDown', altKey: true },
      { modalOpen: true, overlayOpen: true, inEditable: true },
      null,
    ],
    'Alt+Up still moves through the sessions behind a popover': [
      { key: 'ArrowUp', code: 'ArrowUp', altKey: true },
      { overlayOpen: true },
      { command: 'previousSession', prevent: true },
    ],
    'Alt+K still toggles the switcher over a modal overlay': [
      { key: 'k', code: 'KeyK', altKey: true },
      { modalOpen: true, overlayOpen: true },
      { command: 'quickSwitch', prevent: true },
    ],
    'Cmd+T leaves a modal overlay alone': [
      { key: 't', code: 'KeyT', metaKey: true },
      { standalone: true, modalOpen: true, overlayOpen: true },
      null,
    ],
    'Ctrl+slash does nothing': [{ key: '/', ctrlKey: true }, {}, null],
    'plain letters do nothing': [{ key: 'a' }, {}, null],
  };

  for (const [name, [input, ctx, want]] of Object.entries(cases)) {
    it(name, () => {
      assert.deepEqual(resolveKey({ ...KEY, ...input }, { ...CTX, ...ctx }), want);
    });
  }
});
