import { IME_KEY_CODE, KEY_CODE_PREFIX } from '../constants.js';

/**
 * @typedef {'send'|'sendNow'|'newline'|'close'|'interrupt'|'allow'|'allowSession'|'deny'|'newSession'|'pickProject'|'activity'|'previousSession'|'nextSession'|'quickSwitch'|'closeSession'|'deleteSession'|'focusComposer'|'help'} Command
 */
/** @typedef {{key: string, code: string, keyCode?: number, altKey: boolean, ctrlKey: boolean, metaKey: boolean, shiftKey: boolean, isComposing: boolean, repeat?: boolean}} KeyInput */
/**
 * @typedef {object} KeyContext
 * @property {boolean} inComposer
 * @property {boolean} composerEmpty nothing typed in the composer, so a shortcut costs no text
 * @property {boolean} inEditable
 * @property {boolean} overlayOpen
 * @property {boolean} modalOpen a dialog, the picker, the switcher or the help covers the page
 * @property {boolean} justComposed an IME composition ended in this tick
 * @property {boolean} busy session running or awaiting
 * @property {boolean} liveSession a live session is on screen
 * @property {boolean} sessionOnScreen a live or past session is on screen
 * @property {boolean} standalone the page runs as an installed app, which has no tabs to close
 * @property {boolean} interruptible focus is in the composer or the transcript, not in a control Esc belongs to
 * @property {{allow: boolean, allowSession: boolean}|null} pending the request the shortcuts act on
 */

const APPROVAL_CODES = new Set(['KeyS', 'KeyD']);
const EMPTY_COMPOSER_CODES = new Set(['KeyN', 'KeyL']);
// Taken before the key types anything, so the switcher costs no text
const ALWAYS_YIELDED_CODES = new Set(['KeyK']);

/**
 * On macOS the Option key produces characters, so an Alt chord typed into a
 * text field would both insert text and fire the shortcut.
 * @param {string} key
 * @param {string} code
 * @returns {boolean}
 */
function typesText(key, code) {
  if (key === 'Dead') {
    return true;
  }
  const letter = code.startsWith(KEY_CODE_PREFIX)
    ? code.slice(KEY_CODE_PREFIX.length).toLowerCase()
    : '';
  return [...key].length === 1 && key.toLowerCase() !== letter;
}

/**
 * The composer gives up a character only for what it is worth: an approval while one is waiting,
 * a new session or the panel while no text would be lost.
 * @param {string} code
 * @param {KeyContext} ctx
 * @returns {boolean}
 */
function composerYields(code, ctx) {
  if (!ctx.inComposer) {
    return false;
  }
  if (APPROVAL_CODES.has(code)) {
    return ctx.pending !== null;
  }
  if (ALWAYS_YIELDED_CODES.has(code)) {
    return true;
  }
  return EMPTY_COMPOSER_CODES.has(code) && ctx.composerEmpty;
}

// Shortcuts that would act on the page behind a modal overlay or stack a second one on it
const BEHIND_MODAL = new Set(['pickProject', 'activity', 'previousSession', 'nextSession', 'help']);

/** @type {Record<string, Command>} */
const ALT_COMMANDS = {
  // Asking where comes first: a session in the wrong directory costs more than one more key
  KeyN: 'pickProject',
  KeyL: 'activity',
  KeyK: 'quickSwitch',
  ArrowUp: 'previousSession',
  ArrowDown: 'nextSession',
};

/**
 * @param {KeyInput} input
 * @param {KeyContext} ctx
 * @returns {{command: Command, prevent: boolean}|null}
 */
export function resolveKey(input, ctx) {
  const resolved = resolveShortcut(input, ctx);
  if (resolved !== null && ctx.modalOpen && BEHIND_MODAL.has(resolved.command)) {
    return null;
  }
  return resolved;
}

/**
 * @param {KeyInput} input
 * @param {KeyContext} ctx
 * @returns {{command: Command, prevent: boolean}|null}
 */
function resolveShortcut(input, ctx) {
  if (input.isComposing || input.keyCode === IME_KEY_CODE) {
    return null;
  }
  const { key, code, altKey, ctrlKey, metaKey, shiftKey } = input;
  const repeat = input.repeat === true;

  if (altKey && !ctrlKey && !metaKey) {
    if (ctx.inEditable && typesText(key, code) && !composerYields(code, ctx)) {
      return null;
    }
    const pending = ctx.pending;
    if (repeat && APPROVAL_CODES.has(code)) {
      return null;
    }
    if (code === 'KeyS' && pending?.allowSession) {
      return { command: 'allowSession', prevent: true };
    }
    if (code === 'KeyD' && pending) {
      return { command: 'deny', prevent: true };
    }
    // The shifted chord skips the picker, for when the current project is the right one
    if (code === 'KeyN' && shiftKey) {
      return { command: 'newSession', prevent: true };
    }
    const command = ALT_COMMANDS[code];
    return command ? { command, prevent: true } : null;
  }

  // Cmd+K, the switcher key of most Mac apps; only Ctrl+K belongs to the browser there
  if (metaKey && !ctrlKey && !shiftKey && code === 'KeyK') {
    return repeat ? null : { command: 'quickSwitch', prevent: true };
  }

  // In a browser tab the key closes the tab before the page can claim it
  if (code === 'KeyW' && metaKey !== ctrlKey && !altKey && !shiftKey) {
    return !repeat && ctx.standalone && ctx.liveSession
      ? { command: 'closeSession', prevent: true }
      : null;
  }

  // A new tab in a browser, so the installed app gives the same key a new session
  if (code === 'KeyT' && metaKey !== ctrlKey && !altKey && !shiftKey) {
    return !repeat && ctx.standalone ? { command: 'pickProject', prevent: true } : null;
  }

  if (code === 'KeyD' && metaKey !== ctrlKey && !altKey && !shiftKey) {
    return !repeat && ctx.standalone && ctx.sessionOnScreen && !ctx.overlayOpen
      ? { command: 'deleteSession', prevent: true }
      : null;
  }

  // Cmd or Ctrl with Enter types nothing on any layout, unlike an Option chord
  if (key === 'Enter' && (ctrlKey || metaKey) && !shiftKey) {
    if (repeat) {
      return null;
    }
    if (ctx.pending) {
      return ctx.pending.allow ? { command: 'allow', prevent: true } : null;
    }
    return ctx.inComposer && !ctx.justComposed ? { command: 'sendNow', prevent: true } : null;
  }

  if (ctrlKey || metaKey) {
    return null;
  }

  if (key === 'Enter' && ctx.inComposer) {
    if (ctx.justComposed || repeat) {
      return null;
    }
    return shiftKey ? { command: 'newline', prevent: false } : { command: 'send', prevent: true };
  }

  if (key === 'Escape') {
    if (ctx.overlayOpen) {
      return { command: 'close', prevent: true };
    }
    return ctx.busy && ctx.interruptible ? { command: 'interrupt', prevent: true } : null;
  }

  if (!ctx.inEditable) {
    if (key === '/') {
      return { command: 'focusComposer', prevent: true };
    }
    if (key === '?') {
      return { command: 'help', prevent: true };
    }
  }
  return null;
}
