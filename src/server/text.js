import { UNPRINTABLE_ALL_RE } from './constants.js';

/**
 * Text that Claude Code or a server author controls: no control or format characters, one line, bounded.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function cleanText(value, max) {
  const text = String(value ?? '')
    .replace(UNPRINTABLE_ALL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
}
