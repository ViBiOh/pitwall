import { MODEL_TEXT_MAX_CHARS, SHORT_ID_CHARS, UNPRINTABLE_ALL_RE } from './constants.js';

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
  return clipText(text, max);
}

/**
 * @param {string} text
 * @param {number} max in code points, the ellipsis included
 * @returns {string}
 */
export function clipText(text, max) {
  if (text.length <= max) {
    return text;
  }
  const chars = [];
  for (const char of text) {
    if (chars.length === max) {
      return `${chars.slice(0, max - 1).join('')}…`;
    }
    chars.push(char);
  }
  return text;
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
 * A name cleaning would change is not the value Claude Code offers, so a select could not match it.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isModelText(value) {
  return (
    typeof value === 'string' && value !== '' && cleanText(value, MODEL_TEXT_MAX_CHARS) === value
  );
}

/**
 * @param {string} fullId
 * @returns {string}
 */
export function shortId(fullId) {
  return fullId.slice(0, SHORT_ID_CHARS);
}
