import { METER_FULL_PERCENT } from '../constants.js';
import { make } from './dom.js';

/**
 * @param {HTMLProgressElement} node
 * @param {object} options
 * @param {number} options.percent
 * @param {string} options.level
 * @param {string} options.label
 */
export function setMeter(node, { percent, level, label }) {
  node.value = Math.min(percent, METER_FULL_PERCENT);
  node.dataset.level = level;
  node.setAttribute('aria-label', label);
}

/**
 * @param {object} options
 * @param {string} options.className classes besides `meter`
 * @param {{percent: number, level: string, label: string}} [options.reading] left unset for a meter filled in later
 * @param {boolean} [options.hidden]
 * @returns {HTMLProgressElement}
 */
export function meter({ className, reading, hidden }) {
  const node = /** @type {HTMLProgressElement} */ (
    make('progress', { class: `meter ${className}`, max: String(METER_FULL_PERCENT), hidden })
  );
  if (reading !== undefined) {
    setMeter(node, reading);
  }
  return node;
}
