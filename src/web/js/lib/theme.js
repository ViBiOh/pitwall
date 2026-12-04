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
