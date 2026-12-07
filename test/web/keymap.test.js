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
  justComposed: false,
  busy: false,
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
    'Ctrl+Enter does nothing': [{ key: 'Enter', ctrlKey: true }, { inComposer: true }, null],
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
    'Alt+A allows once': [
      { code: 'KeyA', key: 'å', altKey: true },
      { pending: PENDING },
      { command: 'allow', prevent: true },
    ],
    'Alt+A without a pending request': [{ code: 'KeyA', altKey: true }, {}, null],
    'Alt+A is blocked when the card is not approvable': [
      { code: 'KeyA', altKey: true },
      { pending: BLOCKED },
      null,
    ],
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
    'Ctrl+Alt+A does nothing': [
      { code: 'KeyA', altKey: true, ctrlKey: true },
      { pending: PENDING },
      null,
    ],
    'Alt+A while composing does nothing': [
      { code: 'KeyA', altKey: true, isComposing: true },
      { pending: PENDING },
      null,
    ],
    'held Alt+A does not repeat': [
      { code: 'KeyA', key: 'a', altKey: true, repeat: true },
      { pending: PENDING },
      null,
    ],
    'held Alt+D does not repeat': [
      { code: 'KeyD', key: 'd', altKey: true, repeat: true },
      { pending: PENDING },
      null,
    ],
    'Alt+A with the IME key code does nothing': [
      { code: 'KeyA', key: 'a', altKey: true, keyCode: 229 },
      { pending: PENDING },
      null,
    ],
    'Alt+A in a text field that would type a character does nothing': [
      { code: 'KeyA', key: 'å', altKey: true },
      { pending: PENDING, inEditable: true },
      null,
    ],
    'Alt+S after a dead key in a text field does nothing': [
      { code: 'KeyS', key: 'Dead', altKey: true },
      { pending: PENDING, inEditable: true },
      null,
    ],
    'Alt+A in a text field that types nothing allows once': [
      { code: 'KeyA', key: 'a', altKey: true },
      { pending: PENDING, inEditable: true },
      { command: 'allow', prevent: true },
    ],
    'Alt+A in the composer allows once while a request waits': [
      { code: 'KeyA', key: 'å', altKey: true },
      { pending: PENDING, inEditable: true, inComposer: true },
      { command: 'allow', prevent: true },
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
    'Ctrl+slash does nothing': [{ key: '/', ctrlKey: true }, {}, null],
    'plain letters do nothing': [{ key: 'a' }, {}, null],
  };

  for (const [name, [input, ctx, want]] of Object.entries(cases)) {
    it(name, () => {
      assert.deepEqual(resolveKey({ ...KEY, ...input }, { ...CTX, ...ctx }), want);
    });
  }
});
