import { METER_FULL_PERCENT } from '../constants.js';
import { make } from './dom.js';

/**
 * @param {HTMLProgressElement} node
 * @param {object} options
 * @param {number} options.percent
 * @param {'ok'|'warn'|'danger'} options.level
 * @param {string} options.label
 */
export function setMeter(node, { percent, level, label }) {
  node.value = Math.min(percent, METER_FULL_PERCENT);
  // The themes style the bar through the level, the tone colours the rest
  node.dataset.level = level;
  node.classList.remove('tone-ok', 'tone-warn', 'tone-danger');
  node.classList.add(`tone-${level}`);
  node.setAttribute('aria-label', label);
}

/**
 * @param {object} options
 * @param {string} options.className classes besides `meter`
 * @param {{percent: number, level: 'ok'|'warn'|'danger', label: string}} [options.reading] left unset for a meter filled in later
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
