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
 * @param {Choice[]} choices
 * @param {string} typed
 * @returns {number} the choice the typed directory names, -1 for none
 */
export function indexOfTyped(choices, typed) {
  const path = typed.trim().replace(/(?<=.)\/+$/, '');
  return choices.findIndex((choice) => choice.path === path);
}

/**
 * A query that reads as a path is a directory being typed, not a search.
 * @param {string} query
 * @returns {boolean}
 */
export function isProjectSearch(query) {
  const trimmed = query.trim();
  return trimmed !== '' && !/^[/~]/.test(trimmed);
}

/**
 * @param {{favorites: Choice[], recent: Choice[]}} listed
 * @param {string} query each word must appear in the label or the path
 * @returns {{favorites: Choice[], recent: Choice[]}}
 */
export function filterChoices(listed, query) {
  if (!isProjectSearch(query)) {
    return listed;
  }
  const words = query.trim().toLowerCase().split(/\s+/);
  /** @param {Choice} choice */
  const matches = (choice) => {
    const haystack = `${choice.label} ${choice.path}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
  return { favorites: listed.favorites.filter(matches), recent: listed.recent.filter(matches) };
}

/**
 * @param {import('../../../protocol.js').HarnessInfo[]} harnesses what the server offers
 * @param {string} chosen the harness id picked in the dialog, empty for none
 * @returns {boolean} the harness takes a permission mode; one that is not chosen yet or unknown does
 */
export function chosenOffersModes(harnesses, chosen) {
  return harnesses.find((harness) => harness.id === chosen)?.modes !== false;
}
