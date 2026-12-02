import assert from 'node:assert/strict';

/** @typedef {import('../../../src/web/js/lib/transcript.js').Transcript} Transcript */
/** @typedef {import('../../../src/web/js/lib/transcript.js').ToolItem} ToolItem */
/** @typedef {import('../../../src/web/js/lib/transcript.js').TextItem} TextItem */

/**
 * @param {Transcript} transcript
 * @param {string} key
 * @returns {ToolItem}
 */
export function toolItem(transcript, key) {
  const item = transcript.items[key];
  assert.equal(item?.kind, 'tool', key);
  return /** @type {ToolItem} */ (item);
}

/**
 * @param {Transcript} transcript
 * @param {string} key
 * @returns {TextItem}
 */
export function textItem(transcript, key) {
  const item = transcript.items[key];
  assert.equal(item?.kind, 'text', key);
  return /** @type {TextItem} */ (item);
}
