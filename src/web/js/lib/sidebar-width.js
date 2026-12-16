import {
  DECIMAL_RADIX,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from '../constants.js';

export const SIDEBAR_WIDTH_KEY = 'pitwall.sidebarWidth';

/**
 * @param {number} width
 * @returns {number} whole pixels within the allowed range
 */
export function clampSidebarWidth(width) {
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

/**
 * @param {string|null} raw
 * @returns {number} the default width when nothing usable was saved
 */
export function parseSidebarWidth(raw) {
  const width = Number.parseInt(raw ?? '', DECIMAL_RADIX);
  return Number.isNaN(width) ? SIDEBAR_DEFAULT_WIDTH : clampSidebarWidth(width);
}
