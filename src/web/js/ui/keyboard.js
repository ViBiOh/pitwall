import { resolveKey } from '../lib/keymap.js';

/** @typedef {import('../lib/keymap.js').Command} Command */
/** @typedef {import('../lib/keymap.js').KeyContext} KeyContext */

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
