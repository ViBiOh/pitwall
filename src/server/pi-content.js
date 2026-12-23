import { recordsOf, textOf } from './record.js';

/**
 * @param {unknown} content a message content, text or a list of blocks
 * @returns {Record<string, unknown>[]}
 */
export function blocksOf(content) {
  if (typeof content === 'string') {
    return [{ type: 'text', text: content }];
  }
  return recordsOf(content);
}

/**
 * @param {unknown} content a message content, text or a list of blocks
 * @param {string} separator put between the text blocks
 * @returns {string}
 */
export function plainText(content, separator) {
  return blocksOf(content)
    .filter((block) => block.type === 'text')
    .map((block) => textOf(block.text))
    .join(separator);
}
