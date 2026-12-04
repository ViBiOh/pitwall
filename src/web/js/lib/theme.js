/** @typedef {import('../../../protocol.js').ThemeInfo} ThemeInfo */
/** @typedef {import('./store.js').AppState} AppState */

export const THEME_KEY = 'pitwall.theme';

/** @type {ThemeInfo} the look of styles.css, which follows the system light or dark setting */
export const DEFAULT_THEME = {
  id: 'default',
  label: 'Default',
  productName: null,
  greeting: null,
  themeColor: null,
  wakeWord: null,
  wakeReplies: [],
};

/**
 * @param {AppState} state
 * @returns {ThemeInfo[]}
 */
export function themeChoices(state) {
  return [DEFAULT_THEME, ...(state.info?.themes ?? [])];
}

/**
 * A theme stored by another tab or removed from the server looks like the default one.
 * @param {AppState} state
 * @returns {ThemeInfo}
 */
export function currentTheme(state) {
  return state.info?.themes.find((theme) => theme.id === state.theme) ?? DEFAULT_THEME;
}

/**
 * @param {ThemeInfo} theme
 * @returns {string}
 */
export function productName(theme) {
  return theme.productName ?? 'pitwall';
}

/**
 * @param {ThemeInfo} theme
 * @param {string} text
 * @returns {boolean}
 */
export function isWakeCall(theme, text) {
  return theme.wakeWord !== null && text.toLowerCase().includes(theme.wakeWord.toLowerCase());
}

/**
 * @param {ThemeInfo} theme
 * @param {number} random in [0, 1), as Math.random returns
 * @returns {string|null}
 */
export function pickReply(theme, random) {
  return theme.wakeReplies[Math.floor(random * theme.wakeReplies.length)] ?? null;
}
