import { DIFF_MAX_RENDERED_ROWS } from '../constants.js';
import { plural } from '../lib/format.js';
import { highlighted } from './code.js';
import { make } from './dom.js';

/** @typedef {import('../lib/diff.js').HunkSet} HunkSet */
/** @typedef {import('../lib/diff.js').DiffRow} DiffRow */

const MARKS = { add: '+', del: '−', eq: ' ' };

/**
 * @param {number} count
 * @returns {HTMLElement}
 */
function separator(count) {
  return make('div', { class: 'diff-gap' }, `⋯ ${plural(count, 'unchanged line')}`);
}

/**
 * @param {DiffRow} row
 * @param {string} lang
 * @returns {HTMLElement}
 */
function rowView(row, lang) {
  return make(
    'div',
    { class: `diff-row diff-${row.op}` },
    make('span', { class: 'diff-no' }, row.oldNo ?? ''),
    make('span', { class: 'diff-no' }, row.newNo ?? ''),
    make('span', { class: 'diff-mark', 'aria-hidden': 'true' }, MARKS[row.op]),
    make('span', { class: 'diff-text' }, highlighted(row.text, lang)),
  );
}

/**
 * @param {HunkSet} set
 * @returns {boolean} true when rendering would drop rows
 */
export function isRowCapped(set) {
  return set.hunks.reduce((sum, hunk) => sum + hunk.rows.length, 0) > DIFF_MAX_RENDERED_ROWS;
}

/**
 * @param {HunkSet} set
 * @param {{approximate?: boolean, lang?: string}} [options] lang colours each line, '' keeps them plain
 * @returns {HTMLElement}
 */
export function renderDiff(set, { approximate = false, lang = '' } = {}) {
  const root = make('div', { class: 'diff', role: 'group', 'aria-label': 'Diff' });
  let rendered = 0;
  for (const hunk of set.hunks) {
    if (rendered >= DIFF_MAX_RENDERED_ROWS) {
      break;
    }
    if (hunk.skippedBefore > 0) {
      root.appendChild(separator(hunk.skippedBefore));
    }
    for (const row of hunk.rows) {
      if (rendered >= DIFF_MAX_RENDERED_ROWS) {
        break;
      }
      root.appendChild(rowView(row, lang));
      rendered++;
    }
  }
  const total = set.hunks.reduce((sum, hunk) => sum + hunk.rows.length, 0);
  if (total > rendered) {
    root.appendChild(
      make('div', { class: 'diff-gap' }, `⋯ ${total - rendered} more lines not shown`),
    );
  } else if (set.skippedAfter > 0) {
    root.appendChild(separator(set.skippedAfter));
  }
  if (approximate) {
    root.appendChild(
      make('div', { class: 'diff-gap' }, 'Large change: shown as a full replacement'),
    );
  }
  return root;
}
