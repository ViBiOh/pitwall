import { ICON_MEDIUM } from '../constants.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** @type {Record<string, string[]>} */
const PATHS = {
  plus: ['M12 5v14', 'M5 12h14'],
  menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
  bell: ['M6 9a6 6 0 0 1 12 0c0 6 2 7.5 2 7.5H4S6 15 6 9', 'M10 20a2 2 0 0 0 4 0'],
  'bell-off': [
    'M6 9a6 6 0 0 1 9-5.2',
    'M18 9c0 3 .6 4.8 1.3 6',
    'M4 16.5S6 15 6 9',
    'M10 20a2 2 0 0 0 4 0',
    'M4 4l16 16',
  ],
  send: ['M12 19V5', 'M6 11l6-6 6 6'],
  stop: ['M9 7h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  x: ['M6 6l12 12', 'M18 6L6 18'],
  ban: ['M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16', 'M6.3 6.3l11.4 11.4'],
  clock: ['M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16', 'M12 8v4l2.5 2'],
  spinner: ['M12 4a8 8 0 1 0 8 8'],
  terminal: ['M4 6h16v12H4z', 'M7.5 10l3 2-3 2', 'M12.5 14.5h4'],
  file: ['M7 3.5h7l4 4V20.5H7z', 'M14 3.5v4h4'],
  edit: ['M4 20l1-4L16.5 4.5a2 2 0 0 1 3 3L8 19z', 'M14.5 6.5l3 3'],
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14', 'M16.5 16.5L21 21'],
  globe: [
    'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16',
    'M4 12h16',
    'M12 4c2.5 2.2 3.5 5 3.5 8s-1 5.8-3.5 8c-2.5-2.2-3.5-5-3.5-8s1-5.8 3.5-8',
  ],
  agent: ['M9 4h6v4H9z', 'M5 10h14v9H5z', 'M9 14h.01', 'M15 14h.01'],
  question: [
    'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16',
    'M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.5',
    'M12 16.5h.01',
  ],
  plan: ['M6 4h12v16H6z', 'M9 9h6', 'M9 13h6', 'M9 17h3'],
  plug: ['M9 4v5', 'M15 4v5', 'M6 9h12v3a6 6 0 0 1-12 0z', 'M12 18v3'],
  tool: ['M14.5 6a4 4 0 0 0 4.5 5L11 19a2 2 0 0 1-3-3l8-8'],
  chevron: ['M9 6l6 6-6 6'],
  copy: ['M9 9h10v11H9z', 'M5 15V4h10'],
  alert: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'],
  folder: ['M3.5 6.5h6l2 2h9v10h-17z'],
  activity: ['M3 12h4l3-8 4 16 3-8h4'],
  paperclip: [
    'M21.4 11l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5',
  ],
  image: [
    'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
    'M9 8.5h.01',
    'M20 15l-5-5L5 20',
  ],
  more: [
    'M13 5a1 1 0 1 0-2 0 1 1 0 0 0 2 0',
    'M13 12a1 1 0 1 0-2 0 1 1 0 0 0 2 0',
    'M13 19a1 1 0 1 0-2 0 1 1 0 0 0 2 0',
  ],
  archive: ['M4 5h16v4H4z', 'M5.5 9v10h13V9', 'M10 13h4'],
  unarchive: ['M4 5h16v4H4z', 'M5.5 9v10h13V9', 'M12 17v-5', 'M9.5 14.5L12 12l2.5 2.5'],
  trash: ['M5 7h14', 'M10 7V4.5h4V7', 'M6.5 7l.8 12.5h9.4L17.5 7', 'M10.5 11v5', 'M13.5 11v5'],
  broom: ['M15 4l5 5', 'M18 7l-7 7', 'M11 14l-4 .5L4 20l8-1.5z'],
  pumpkin: [
    'M12 7c-5 0-8 2.5-8 6.5S7 20 12 20s8-2.5 8-6.5S17 7 12 7z',
    'M12 7c-2 1.5-2.5 4-2.5 6.5S10 18.5 12 20',
    'M12 7c2 1.5 2.5 4 2.5 6.5S14 18.5 12 20',
    'M12 7V4.5l2-1',
  ],
  tree: ['M12 3l6 7h-3l5 6h-4l4 5H4l4-5H4l5-6H6z', 'M12 21v1.5'],
  branch: ['M7 4v10', 'M7 18a2 2 0 1 0 0 .01', 'M17 6a2 2 0 1 0 0 .01', 'M17 8c0 5-10 3-10 6'],
};

/**
 * @param {string} name
 * @param {number} [size]
 * @returns {SVGSVGElement}
 */
export function icon(name, size = ICON_MEDIUM) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon icon-${name}`);
  for (const data of PATHS[name] ?? PATHS.tool) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', data);
    svg.appendChild(path);
  }
  return svg;
}
