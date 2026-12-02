import { COPIED_MS, ICON_SMALL } from '../constants.js';
import { make } from './dom.js';
import { icon } from './icons.js';

/** @type {() => void} */
let onFailure = () => {};

/** @param {() => void} handler told when the browser refuses to copy */
export function setCopyFailureHandler(handler) {
  onFailure = handler;
}

/**
 * @param {string | (() => string)} text a function is read on every click, for a button whose text changes
 * @param {string} label what the button's name says it copies
 * @returns {HTMLElement}
 */
export function copyButton(text, label) {
  const button = make(
    'button',
    { type: 'button', class: 'icon-button small', 'aria-label': label, title: 'Copy' },
    icon('copy', ICON_SMALL),
  );
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text);
    } catch {
      onFailure();
      return;
    }
    button.replaceChildren(icon('check', ICON_SMALL));
    setTimeout(() => button.replaceChildren(icon('copy', ICON_SMALL)), COPIED_MS);
  });
  return button;
}
