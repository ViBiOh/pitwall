import {
  DECIMAL_RADIX,
  MAX_HEADING_LEVEL,
  MARKDOWN_MAX_COLUMNS,
  MARKDOWN_MAX_DEPTH,
  MARKDOWN_MAX_INDENT,
  MARKDOWN_MIN_FENCE_MARKS,
  MARKDOWN_MIN_RULE_MARKS,
} from '../constants.js';
import { parseInline } from './markdown-inline.js';

/** @typedef {import('./markdown-inline.js').Inline} Inline */
/** @typedef {import('./markdown-inline.js').WorkMeter} WorkMeter */
/** @typedef {'left'|'right'|'center'|null} Align */
/** @typedef {{checked: boolean|null, children: Block[]}} ListItem */
/**
 * @typedef {{type: 'heading', level: number, children: Inline[]}
 *   | {type: 'paragraph', children: Inline[]}
 *   | {type: 'code', lang: string, text: string, closed: boolean}
 *   | {type: 'blockquote', children: Block[]}
 *   | {type: 'list', ordered: boolean, start: number, items: ListItem[]}
 *   | {type: 'table', align: Align[], head: Inline[][], rows: Inline[][][]}
 *   | {type: 'hr'}} Block
 */

const QUOTE = /^ {0,3}> ?/;
const LIST_MARKER = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const ALIGN_CELL = /^:?-+:?$/;
const TASK = /^\[( |x|X)\][ \t]+/;

/**
 * @param {string} src
 * @param {WorkMeter} [meter] receives the characters scanned and the budget they were drawn from
 * @returns {Block[]}
 */
export function parseMarkdown(src, meter) {
  return parseBlocks(src.replace(/\r\n?/g, '\n').split('\n'), 0, meter ?? null);
}

/**
 * @param {string} line
 * @returns {number} count of leading spaces, or -1 when it is more than allowed for a block marker
 */
function blockIndent(line) {
  let indent = 0;
  while (line[indent] === ' ') {
    indent++;
  }
  return indent > MARKDOWN_MAX_INDENT ? -1 : indent;
}

/**
 * @param {string} line
 * @returns {{marker: string, lang: string}|null}
 */
export function parseFenceOpen(line) {
  const indent = blockIndent(line);
  const mark = line[indent];
  if (indent < 0 || (mark !== '`' && mark !== '~')) {
    return null;
  }
  let end = indent;
  while (line[end] === mark) {
    end++;
  }
  if (end - indent < MARKDOWN_MIN_FENCE_MARKS) {
    return null;
  }
  const info = line.slice(end);
  if (mark === '`' && info.includes('`')) {
    return null;
  }
  return { marker: line.slice(indent, end), lang: info.trim().split(/\s+/)[0] };
}

/**
 * @param {string} marker the backticks or tildes that opened the fence
 * @returns {RegExp} matches the line that closes it
 */
function fenceCloser(marker) {
  return new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*$`);
}

/**
 * @param {string[]} lines
 * @param {number} start
 * @returns {{lang: string, text: string, closed: boolean, next: number}|null} the fenced block opened at start, an unclosed one running to the end
 */
export function readFence(lines, start) {
  const fence = parseFenceOpen(lines[start]);
  if (fence === null) {
    return null;
  }
  const line = lines[start];
  const indent = line.length - line.trimStart().length;
  const close = fenceCloser(fence.marker);
  const body = [];
  let i = start + 1;
  while (i < lines.length && !close.test(lines[i])) {
    body.push(lines[i].slice(Math.min(indent, lines[i].length - lines[i].trimStart().length)));
    i++;
  }
  return { lang: fence.lang, text: body.join('\n'), closed: i < lines.length, next: i + 1 };
}

/**
 * @param {string} line
 * @returns {{level: number, text: string}|null}
 */
function parseHeading(line) {
  const indent = blockIndent(line);
  if (indent < 0 || line[indent] !== '#') {
    return null;
  }
  let end = indent;
  while (line[end] === '#') {
    end++;
  }
  const level = end - indent;
  if (level > MAX_HEADING_LEVEL || (end < line.length && line[end] !== ' ' && line[end] !== '\t')) {
    return null;
  }
  let text = line.slice(end).trim();
  let closing = text.length;
  while (closing > 0 && text[closing - 1] === '#') {
    closing--;
  }
  if (
    closing < text.length &&
    (closing === 0 || text[closing - 1] === ' ' || text[closing - 1] === '\t')
  ) {
    text = text.slice(0, closing).trimEnd();
  }
  return { level, text };
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function isRule(line) {
  const indent = blockIndent(line);
  const mark = line[indent];
  if (indent < 0 || (mark !== '-' && mark !== '*' && mark !== '_')) {
    return false;
  }
  let marks = 0;
  for (let i = indent; i < line.length; i++) {
    if (line[i] === mark) {
      marks++;
    } else if (line[i] !== ' ') {
      return false;
    }
  }
  return marks >= MARKDOWN_MIN_RULE_MARKS;
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function isAlignRow(line) {
  let text = line.trim();
  if (text.startsWith('|')) {
    text = text.slice(1);
  }
  if (text.endsWith('|')) {
    text = text.slice(0, -1);
  }
  return text !== '' && text.split('|').every((cell) => ALIGN_CELL.test(cell.trim()));
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function startsBlock(line) {
  if (parseFenceOpen(line) || parseHeading(line) || isRule(line) || QUOTE.test(line)) {
    return true;
  }
  const marker = LIST_MARKER.exec(line);
  return marker !== null && (/^[-*+]$/.test(marker[2]) || /^1[.)]$/.test(marker[2]));
}

/**
 * @param {string[]} lines
 * @param {number} depth
 * @param {WorkMeter|null} meter
 * @returns {Block[]}
 */
function parseBlocks(lines, depth, meter) {
  /** @type {Block[]} */
  const blocks = [];
  if (depth > MARKDOWN_MAX_DEPTH) {
    blocks.push({ type: 'paragraph', children: [{ type: 'text', value: lines.join('\n') }] });
    return blocks;
  }
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      continue;
    }

    const fence = readFence(lines, i);
    if (fence) {
      blocks.push({ type: 'code', lang: fence.lang, text: fence.text, closed: fence.closed });
      i = fence.next;
      continue;
    }

    const heading = parseHeading(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading.level,
        children: parseInline(heading.text, meter),
      });
      i++;
      continue;
    }

    if (isRule(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        inner.push(lines[i].replace(QUOTE, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', children: parseBlocks(inner, depth + 1, meter) });
      continue;
    }

    if (LIST_MARKER.test(line)) {
      const parsed = parseList(lines, i, depth, meter);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isAlignRow(lines[i + 1])) {
      const table = parseTable(lines, i, meter);
      if (table) {
        blocks.push(table.block);
        i = table.next;
        continue;
      }
    }

    const paragraph = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== '' && !startsBlock(lines[i])) {
      paragraph.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n').trim(), meter) });
  }
  return blocks;
}

/**
 * @param {string[]} lines
 * @param {number} start
 * @param {number} depth
 * @param {WorkMeter|null} meter
 * @returns {{block: Block, next: number}}
 */
function parseList(lines, start, depth, meter) {
  const first = /** @type {RegExpExecArray} */ (LIST_MARKER.exec(lines[start]));
  const baseIndent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const startNumber = ordered ? Number.parseInt(first[2], DECIMAL_RADIX) : 1;
  /** @type {ListItem[]} */
  const items = [];
  let i = start;
  let blankRunEnd = -1;
  let ahead = -1;
  while (i < lines.length) {
    const marker = LIST_MARKER.exec(lines[i]);
    if (
      !marker ||
      marker[1].length < baseIndent ||
      marker[1].length >= baseIndent + 2 ||
      /\d/.test(marker[2]) !== ordered
    ) {
      break;
    }
    const content = [marker[3]];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      const indent = next.length - next.trimStart().length;
      if (next.trim() === '') {
        if (blankRunEnd <= i) {
          ahead = i + 1;
          while (ahead < lines.length && lines[ahead].trim() === '') {
            ahead++;
          }
          blankRunEnd = ahead;
        }
        const after = lines[ahead];
        if (after === undefined || after.length - after.trimStart().length < baseIndent + 2) {
          break;
        }
        content.push('');
        i++;
      } else if (indent >= baseIndent + 2) {
        content.push(next.slice(baseIndent + 2));
        i++;
      } else {
        break;
      }
    }
    let checked = null;
    const task = TASK.exec(content[0]);
    if (task) {
      checked = task[1] !== ' ';
      content[0] = content[0].slice(task[0].length);
    }
    items.push({ checked, children: parseBlocks(content, depth + 1, meter) });
    while (i < lines.length && lines[i].trim() === '' && LIST_MARKER.test(lines[i + 1] ?? '')) {
      i++;
    }
  }
  return { block: { type: 'list', ordered, start: startNumber, items }, next: i };
}

/**
 * @param {string} row
 * @returns {string[]}
 */
function splitRow(row) {
  const cells = [];
  let current = '';
  let inCode = false;
  const trimmed = row.trim();
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];
    if (char === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (char === '`') {
      inCode = !inCode;
      current += char;
    } else if (char === '|' && !inCode) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  if (trimmed.startsWith('|')) {
    cells.shift();
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    cells.pop();
  }
  return cells.map((cell) => cell.trim());
}

/**
 * @param {string[]} lines
 * @param {number} start
 * @param {WorkMeter|null} meter
 * @returns {{block: Block, next: number}|null}
 */
function parseTable(lines, start, meter) {
  const head = splitRow(lines[start]);
  const alignCells = splitRow(lines[start + 1]);
  if (head.length !== alignCells.length || head.length > MARKDOWN_MAX_COLUMNS) {
    return null;
  }
  /** @type {Align[]} */
  const align = alignCells.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) {
      return 'center';
    }
    if (left) {
      return 'left';
    }
    return right ? 'right' : null;
  });
  const rows = [];
  let i = start + 2;
  while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
    const cells = splitRow(lines[i]);
    cells.length = head.length;
    rows.push(Array.from(cells, (cell) => parseInline(cell ?? '', meter)));
    i++;
  }
  return {
    block: { type: 'table', align, head: head.map((cell) => parseInline(cell, meter)), rows },
    next: i,
  };
}
