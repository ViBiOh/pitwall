/**
 * @template {object} Row
 * @param {Row[]} before
 * @param {Row[]} after
 * @param {readonly (keyof Row)[]} fields the only fields a view shows
 * @returns {boolean} true when no listed field differs, row by row
 */
export function sameRows(before, after, fields) {
  return (
    before.length === after.length &&
    before.every((row, index) => fields.every((field) => row[field] === after[index][field]))
  );
}
