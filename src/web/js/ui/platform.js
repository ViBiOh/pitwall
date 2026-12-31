/** @type {{userAgentData?: {platform?: string}, userAgent?: string}} */
const agent = globalThis.navigator ?? {};

export const PLATFORM = agent.userAgentData?.platform ?? agent.userAgent ?? '';

export const IS_APPLE = /mac|iphone|ipad/i.test(PLATFORM);

export const ALT = IS_APPLE ? '⌥' : 'Alt+';
export const ALLOW_KEYS = IS_APPLE ? '⌘↩' : 'Ctrl+Enter';
export const NEW_KEYS = IS_APPLE ? '⌘T' : 'Ctrl+T';
export const CLOSE_KEYS = IS_APPLE ? '⌘W' : 'Ctrl+W';
export const DELETE_KEYS = IS_APPLE ? '⌘D' : 'Ctrl+D';

/** @returns {boolean} */
export function isStandalone() {
  return globalThis.matchMedia?.('(display-mode: standalone)').matches === true;
}

/** @typedef {{label: string, aria: string}} Shortcut */

/** @type {Record<'pickProject'|'activity'|'send'|'sendNow'|'escape', Shortcut>} */
export const KEYS = {
  pickProject: { label: `${ALT}N`, aria: 'Alt+N' },
  activity: { label: `${ALT}L`, aria: 'Alt+L' },
  send: { label: 'Enter', aria: 'Enter' },
  sendNow: { label: ALLOW_KEYS, aria: 'Meta+Enter Control+Enter' },
  escape: { label: 'Esc', aria: 'Escape' },
};

/**
 * Shown on hover so the key is learnt from the button it replaces.
 * @param {string} label
 * @param {Shortcut} key
 * @returns {{title: string, 'aria-keyshortcuts': string}}
 */
export function withShortcut(label, key) {
  return { title: `${label} (${key.label})`, 'aria-keyshortcuts': key.aria };
}
