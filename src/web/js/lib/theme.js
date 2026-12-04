/** @typedef {'default'|'jarvis'|'christmas'|'halloween'} Theme */

export const THEME_KEY = 'pitwall.theme';

/** @type {Theme[]} */
export const THEMES = ['default', 'jarvis', 'christmas', 'halloween'];

/** @type {Record<Theme, string>} */
export const THEME_LABELS = {
  default: 'Default',
  jarvis: 'JARVIS',
  christmas: 'Christmas',
  halloween: 'Halloween',
};

/** @type {Partial<Record<Theme, string>>} the default theme keeps the light and dark colors of index.html */
export const THEME_COLORS = { jarvis: '#050a12', christmas: '#0d1a13', halloween: '#120b17' };

/** @type {Partial<Record<Theme, string>>} */
export const GREETINGS = {
  jarvis: 'Hello sir, how may I help you today?',
  christmas: 'Ho ho ho! What shall we build today?',
  halloween: 'Happy haunting! What shall we conjure up tonight?',
};

/**
 * Anything stored by another version or edited by hand falls back to the default.
 * @param {string|null} raw
 * @returns {Theme}
 */
export function parseTheme(raw) {
  return THEMES.find((theme) => theme === raw) ?? 'default';
}

/**
 * @param {Theme} theme
 * @returns {string}
 */
export function productName(theme) {
  return theme === 'jarvis' ? 'JARVIS' : 'pitwall';
}
