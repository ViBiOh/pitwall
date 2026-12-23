/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>[]} the records of a list, nothing for any other value
 */
export function recordsOf(value) {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/**
 * @param {unknown} value
 * @returns {string} the text itself, an empty text for any other value
 */
export function textOf(value) {
  return typeof value === 'string' ? value : '';
}
