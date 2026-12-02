import { HASH_MULTIPLIER, HUE_DEGREES } from '../constants.js';
import { revealInvisible } from './format.js';

/**
 * @param {string} name
 * @returns {number} a stable hue in degrees, so tabs of different servers can be told apart
 */
export function nameHue(name) {
  let hash = 0;
  for (const char of name) {
    hash = (hash * HASH_MULTIPLIER + /** @type {number} */ (char.codePointAt(0))) % HUE_DEGREES;
  }
  return hash;
}

/**
 * @param {{name: string, host: string}|null} info
 * @param {string} name the label on screen, which survives a lost connection
 * @returns {string} tooltip text: the host only when it says something the name does not
 */
export function hostTitle(info, name) {
  if (info === null || info.name === info.host) {
    return revealInvisible(name);
  }
  return `${revealInvisible(info.name)} on ${revealInvisible(info.host)}`;
}
