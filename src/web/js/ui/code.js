import { highlightNodes } from '../lib/highlight.js';

/**
 * @param {string} text
 * @param {string} lang a fence name, '' for plain text
 * @returns {Node[]}
 */
export function highlighted(text, lang) {
  return /** @type {Node[]} */ (/** @type {unknown} */ (highlightNodes(document, text, lang)));
}
