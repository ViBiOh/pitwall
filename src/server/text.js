import { MODEL_TEXT_MAX_CHARS, UNPRINTABLE_ALL_RE } from './constants.js';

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

/**
 * @param {unknown} value
 * @param {number} max
 * @param {boolean} allowBlank
 * @returns {string | null} what is wrong with the text, null when it is fine
 */
export function textProblem(value, max, allowBlank) {
  if (typeof value !== 'string' || (value.trim() === '' && !allowBlank)) {
    return `must be a ${allowBlank ? 'string' : 'non-blank string'}`;
  }
  return value.length > max ? `must be at most ${max} characters` : null;
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function isModelText(value) {
  return textProblem(value, MODEL_TEXT_MAX_CHARS, false) === null;
}
