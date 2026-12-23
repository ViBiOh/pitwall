import { IME_KEY_CODE } from '../constants.js';
import { resolveKey } from '../lib/keymap.js';

/** @typedef {import('../lib/keymap.js').Command} Command */
/** @typedef {import('../lib/keymap.js').KeyContext} KeyContext */

/**
 * @param {KeyboardEvent} event
 * @param {string} key a `KeyboardEvent.key` value
 * @returns {boolean} the key was pressed outside an input method composition, which sends its own
 * keydowns for the keys that confirm a candidate
 */
export function isPlainKey(event, key) {
  return event.key === key && !event.isComposing && event.keyCode !== IME_KEY_CODE;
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
