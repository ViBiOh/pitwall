/**
 * @param {number} index the current row, -1 when none is
 * @param {number} step 1 or -1
 * @param {number} length
 * @returns {number} the row `step` away, wrapping around at both ends
 */
export function wrapIndex(index, step, length) {
  if (length === 0) {
    return 0;
  }
  return (((index + step) % length) + length) % length;
}

/**
 * @param {string|undefined} previousKey the key of the row that was active, undefined to start over
 * @param {string[]} keys the keys of the rows now shown
 * @returns {number} the row to make active: the previous one if it is still there, else the first
 */
export function keepActive(previousKey, keys) {
  return previousKey === undefined ? 0 : Math.max(0, keys.indexOf(previousKey));
}
