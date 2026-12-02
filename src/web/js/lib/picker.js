import { projectLabels } from './projects.js';

/** @typedef {{path: string, label: string, isDefault: boolean}} Choice */

/**
 * @param {object} input
 * @param {{label: string, path: string}[]} input.favorites
 * @param {string} input.defaultCwd
 * @param {string[]} input.known recent projects, most recent first
 * @returns {{favorites: Choice[], recent: Choice[]}} each directory appears once, favorites first
 */
export function pickerChoices({ favorites, defaultCwd, known }) {
  /** @type {Map<string, string>} */
  const named = new Map();
  for (const { label, path } of favorites) {
    if (!named.has(path)) {
      named.set(path, label);
    }
  }
  const others = [...new Set([defaultCwd, ...known])].filter(
    (path) => path !== '' && !named.has(path),
  );
  const labels = projectLabels(others);
  /** @param {string} path @param {string} label */
  const choice = (path, label) => ({ path, label, isDefault: path === defaultCwd });
  return {
    favorites: [...named].map(([path, label]) => choice(path, label)),
    recent: others.map((path) => choice(path, labels.get(path) ?? path)),
  };
}

/**
 * @param {string} typed
 * @param {{favorites: Choice[], recent: Choice[]}} listed
 * @returns {boolean} true for a directory the user has not picked from the lists before
 */
export function isUnlistedDirectory(typed, listed) {
  const path = typed.trim().replace(/(?<=.)\/+$/, '');
  return path !== '' && ![...listed.favorites, ...listed.recent].some((item) => item.path === path);
}
