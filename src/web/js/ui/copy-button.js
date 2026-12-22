import { COPIED_MS, ICON_SMALL } from '../constants.js';
import { iconButton } from './buttons.js';
import { icon } from './icons.js';

/** @type {() => void} */
let onFailure = () => {};

/** @type {() => void} */
let onSuccess = () => {};

/** @param {() => void} handler told when the browser refuses to copy */
export function setCopyFailureHandler(handler) {
  onFailure = handler;
}

/** @param {() => void} handler told when a copy went through, for a screen reader to hear */
export function setCopySuccessHandler(handler) {
  onSuccess = handler;
}

/**
 * @param {string | (() => string)} text a function is read on every click, for a button whose text changes
 * @param {string} label what the button's name says it copies
 * @returns {HTMLElement}
 */
export function copyButton(text, label) {
  const button = iconButton({
    icon: 'copy',
    size: ICON_SMALL,
    label,
    tooltip: 'Copy',
    className: 'small',
  });
  /** @type {ReturnType<typeof setTimeout>|null} */
  let restore = null;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text);
    } catch {
      onFailure();
      return;
    }
    button.replaceChildren(icon('check', ICON_SMALL));
    onSuccess();
    if (restore !== null) {
      clearTimeout(restore);
    }
    restore = setTimeout(() => button.replaceChildren(icon('copy', ICON_SMALL)), COPIED_MS);
  });
  return button;
}
