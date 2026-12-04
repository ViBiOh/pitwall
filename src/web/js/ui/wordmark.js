import { ICON_MEDIUM } from '../constants.js';
import { make } from './dom.js';
import { icon } from './icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** @type {Partial<Record<import('../lib/theme.js').Theme, string>>} */
const EMBLEMS = { christmas: 'tree', halloween: 'pumpkin' };

// Hand drawn on a 10x14 grid per letter so the HUD lettering needs no web font, which the CSP forbids.
const JARVIS_STROKES = [
  'M3 0H10V11L7 14H3L0 11V9',
  'M14 14V4L18 0H20L24 4V14',
  'M14 8H24',
  'M28 14V0H35L38 3V5L35 8H28',
  'M33 8L38 14',
  'M42 0V8L47 14L52 8V0',
  'M57 0H65',
  'M61 0V14',
  'M57 14H65',
  'M80 0H73L70 3V5L73 7H77L80 9V11L77 14H70',
];

/**
 * @param {import('../lib/theme.js').Theme} theme
 * @param {string} className
 * @param {'h1'|'span'} tag
 * @returns {HTMLElement}
 */
export function wordmark(theme, className, tag) {
  const emblem = EMBLEMS[theme];
  if (emblem) {
    return make(
      tag,
      { class: `${className} wordmark-emblem` },
      icon(emblem, ICON_MEDIUM),
      'pitwall',
    );
  }
  if (theme !== 'jarvis') {
    return make(tag, { class: className }, 'pitwall');
  }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '-1 -1 82 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('stroke-linejoin', 'miter');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'wordmark-glyphs');
  for (const data of JARVIS_STROKES) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', data);
    svg.appendChild(path);
  }
  return make(
    tag,
    { class: `${className} wordmark-jarvis` },
    svg,
    make('span', { class: 'sr-only' }, 'JARVIS'),
  );
}
