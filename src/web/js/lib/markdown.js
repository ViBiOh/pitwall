import {
  DECIMAL_RADIX,
  MAX_HEADING_LEVEL,
  MARKDOWN_MAX_COLUMNS,
  MARKDOWN_MAX_DEPTH,
  MARKDOWN_MAX_INDENT,
  MARKDOWN_MIN_FENCE_MARKS,
  MARKDOWN_MIN_RULE_MARKS,
  MARKDOWN_MAX_LABEL,
  MARKDOWN_MAX_SPAN,
  MARKDOWN_MAX_URL,
  MARKDOWN_WORK_BASE,
  MARKDOWN_WORK_PER_CHAR,
} from '../constants.js';
import { safeHref } from './format.js';

/**
 * @typedef {{type: 'text', value: string}
 *   | {type: 'strong' | 'em' | 'del', children: Inline[]}
 *   | {type: 'inlineCode', value: string}
 *   | {type: 'link', href: string, children: Inline[]}
 *   | {type: 'br'}} Inline
 */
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

/** @typedef {{memo: Map<string, {from: number, end: number}>, left: number, meter: WorkMeter|null, maxSpan: number}} ScanState */

const QUOTE = /^ {0,3}> ?/;
const LIST_MARKER = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const ALIGN_CELL = /^:?-+:?$/;
const TASK = /^\[( |x|X)\][ \t]+/;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const ALNUM = /[A-Za-z0-9]/;
const AUTOLINK = new RegExp(`<(https?://[^\\s<>]{1,${MARKDOWN_MAX_URL}})>`, 'y');
const SPECIAL = /[\\\n`<[!*_~]|https?:\/\//g;
const BARE_URL = new RegExp(`https?://[^\\s<]{1,${MARKDOWN_MAX_URL}}`, 'y');
const AT_MOST_A_WORD_TO_LINE_END = /^[ \t]*[^\s`]*[ \t]*\n/;

/** @typedef {{work: number, budget: number, spans: number}} WorkMeter */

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
function parseFenceOpen(line) {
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
function readFence(lines, start) {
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
 * @param {string} raw the text between the backtick runs of a code span
 * @returns {string}
 */
function codeSpanValue(raw) {
  const value = raw.replace(/\n/g, ' ');
  if (value.length > 2 && value.startsWith(' ') && value.endsWith(' ') && value.trim() !== '') {
    return value.slice(1, -1);
  }
  return value;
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

/**
 * @param {string} src
 * @param {WorkMeter|null} meter
 * @param {number} [depth]
 * @param {boolean} [inLink]
 * @returns {Inline[]}
 */
function parseInline(src, meter, depth = 0, inLink = false) {
  if (depth > MARKDOWN_MAX_DEPTH) {
    return [{ type: 'text', value: src }];
  }
  const budget = MARKDOWN_WORK_PER_CHAR * src.length + MARKDOWN_WORK_BASE;
  /** @type {ScanState} */
  const state = { memo: new Map(), left: budget, meter, maxSpan: MARKDOWN_MAX_SPAN };
  const nodes = scanInline(src, depth, inLink, state);
  if (meter !== null) {
    meter.work += budget - state.left;
    meter.budget += budget;
    meter.spans += 1;
  }
  return nodes;
}

/**
 * @param {string} src
 * @param {number} depth
 * @param {boolean} inLink
 * @param {ScanState} state
 * @returns {Inline[]}
 */
function scanInline(src, depth, inLink, state) {
  /** @type {Inline[]} */
  const nodes = [];
  let text = '';
  let i = 0;

  function flush() {
    if (text !== '') {
      nodes.push({ type: 'text', value: text });
      text = '';
    }
  }

  /**
   * @param {Inline} node
   * @param {number} next
   */
  function emit(node, next) {
    flush();
    nodes.push(node);
    i = next;
  }

  /**
   * @param {number} from
   * @param {string} delim
   * @returns {number}
   */
  function findCloser(from, delim) {
    const char = delim[0];
    return scanWithMemo(state, delim, from, src.length, (start, limit) => {
      let j = start;
      while (j < limit) {
        const current = src[j];
        if (current === '\\') {
          j += 2;
          continue;
        }
        if (current === '`') {
          const run = backtickRun(src, j);
          const end = findBacktickEnd(src, j + run, run, state);
          j = end === -1 ? j + run : end + run;
          continue;
        }
        if (current !== char) {
          j++;
          continue;
        }
        let runEnd = j;
        while (src[runEnd] === char) {
          runEnd++;
        }
        const runLength = runEnd - j;
        const before = src[j - 1];
        const after = src[runEnd];
        const closes =
          j > from &&
          before !== undefined &&
          !/\s/.test(before) &&
          (char !== '_' || after === undefined || !ALNUM.test(after));
        if (runLength >= delim.length && closes && (delim.length > 1 || runLength === 1)) {
          return runEnd - delim.length;
        }
        j = runEnd;
      }
      return -1;
    });
  }

  /**
   * @param {string} delim
   * @param {'strong'|'em'|'del'} type
   * @returns {boolean}
   */
  function tryEmphasis(delim, type) {
    const next = src[i + delim.length];
    if (next === undefined || /\s/.test(next)) {
      return false;
    }
    if (delim[0] === '_' && i > 0 && ALNUM.test(src[i - 1])) {
      return false;
    }
    const close = findCloser(i + delim.length, delim);
    if (close === -1) {
      return false;
    }
    const children = parseInline(
      src.slice(i + delim.length, close),
      state.meter,
      depth + 1,
      inLink,
    );
    emit({ type, children }, close + delim.length);
    return true;
  }

  while (i < src.length) {
    SPECIAL.lastIndex = i;
    const special = SPECIAL.exec(src);
    const stop = special ? special.index : src.length;
    if (stop > i) {
      text += src.slice(i, stop);
      i = stop;
      continue;
    }
    const char = src[i];

    if (char === '\\' && i + 1 < src.length && PUNCTUATION.test(src[i + 1])) {
      text += src[i + 1];
      i += 2;
      continue;
    }

    if (char === '\n') {
      emit({ type: 'br' }, i + 1);
      continue;
    }

    if (char === '`') {
      const run = backtickRun(src, i);
      const end = findBacktickEnd(src, i + run, run, state);
      if (end === -1) {
        text += src.slice(i, i + run);
        i += run;
        continue;
      }
      emit({ type: 'inlineCode', value: codeSpanValue(src.slice(i + run, end)) }, end + run);
      continue;
    }

    if (char === '<' && !inLink) {
      AUTOLINK.lastIndex = i;
      const match = AUTOLINK.exec(src);
      if (match && safeHref(match[1])) {
        emit(
          { type: 'link', href: match[1], children: [{ type: 'text', value: match[1] }] },
          i + match[0].length,
        );
        continue;
      }
    }

    if ((char === '[' || (char === '!' && src[i + 1] === '[')) && !inLink) {
      const isImage = char === '!';
      const parsed = parseLink(src, isImage ? i + 1 : i, state);
      if (parsed) {
        const raw = src.slice(i, parsed.end);
        const href = safeHref(parsed.href);
        if (href === null) {
          text += raw;
        } else if (isImage) {
          const label = parsed.label === '' ? href : parsed.label;
          emit({ type: 'link', href, children: [{ type: 'text', value: label }] }, parsed.end);
          continue;
        } else {
          emit(
            {
              type: 'link',
              href,
              children: parseInline(parsed.label, state.meter, depth + 1, true),
            },
            parsed.end,
          );
          continue;
        }
        i = parsed.end;
        continue;
      }
    }

    if (char === 'h' && src[i + 1] === 't' && !inLink && !(i > 0 && ALNUM.test(src[i - 1]))) {
      BARE_URL.lastIndex = i;
      const match = BARE_URL.exec(src);
      if (match) {
        const url = trimUrl(match[0]);
        if (safeHref(url)) {
          emit(
            { type: 'link', href: url, children: [{ type: 'text', value: url }] },
            i + url.length,
          );
          continue;
        }
      }
    }

    if (char === '*' || char === '_') {
      const strong = src[i + 1] === char && tryEmphasis(char + char, 'strong');
      if (strong || tryEmphasis(char, 'em')) {
        continue;
      }
      const run = src.slice(i).match(char === '*' ? /^\*+/ : /^_+/);
      const length = run ? run[0].length : 1;
      text += src.slice(i, i + length);
      i += length;
      continue;
    }

    if (char === '~' && src[i + 1] === '~' && tryEmphasis('~~', 'del')) {
      continue;
    }

    text += char;
    i++;
  }
  flush();
  return nodes;
}

/**
 * @param {string} src
 * @param {number} position
 * @returns {number}
 */
function backtickRun(src, position) {
  let end = position;
  while (src[end] === '`') {
    end++;
  }
  return end - position;
}

/**
 * @param {string} src
 * @param {number} from
 * @param {number} run
 * @param {ScanState} state
 * @returns {number}
 */
function findBacktickEnd(src, from, run, state) {
  return scanWithMemo(state, `\`${run}`, from, src.length, (start, limit) => {
    let j = start;
    while (j < limit) {
      if (src[j] !== '`') {
        j++;
        continue;
      }
      const length = backtickRun(src, j);
      if (length === run) {
        return j;
      }
      j += length;
    }
    return -1;
  });
}

/**
 * Remembers the range already scanned without a hit, so a run of unmatched
 * openers stays linear instead of rescanning the same text. Every scan also
 * draws from a per-parse work budget; once spent, scans report no match.
 * @param {ScanState} state
 * @param {string} key
 * @param {number} from
 * @param {number} length
 * @param {(start: number, limit: number) => number} scan
 * @returns {number}
 */
function scanWithMemo(state, key, from, length, scan) {
  const limit = Math.min(length, from + state.maxSpan);
  const prior = state.memo.get(key);
  const resumes = prior !== undefined && from >= prior.from && from <= prior.end;
  const start = resumes ? prior.end : from;
  if (start >= limit || state.left <= 0) {
    return -1;
  }
  const found = scan(start, limit);
  state.left -= (found === -1 ? limit : found) - start;
  if (found === -1) {
    state.memo.set(key, { from: resumes ? prior.from : from, end: limit });
  }
  return found;
}

/**
 * @param {string} url
 * @returns {string}
 */
function trimUrl(url) {
  let end = url.length;
  while (end > 0) {
    const last = url[end - 1];
    if (last === ')') {
      const body = url.slice(0, end);
      if (countChar(body, ')') <= countChar(body, '(')) {
        break;
      }
    } else if (!'.,:;!?'.includes(last)) {
      break;
    }
    end--;
  }
  return url.slice(0, end);
}

/**
 * @param {string} text
 * @param {string} char
 * @returns {number}
 */
function countChar(text, char) {
  let count = 0;
  for (const current of text) {
    if (current === char) {
      count++;
    }
  }
  return count;
}

/**
 * @param {string} src
 * @param {string} char
 * @param {number} from
 * @param {number} limit
 * @param {ScanState} state
 * @returns {number}
 */
function indexWithin(src, char, from, limit, state) {
  const end = Math.min(src.length, limit);
  const found = src.indexOf(char, from);
  const hit = found !== -1 && found < end ? found : -1;
  state.left -= Math.max(0, (hit === -1 ? end : hit) - from);
  return hit;
}

/**
 * @param {string} src
 * @param {number} open index of '['
 * @param {ScanState} state
 * @returns {{label: string, href: string, end: number}|null}
 */
function parseLink(src, open, state) {
  if (state.left <= 0) {
    return null;
  }
  const limit = Math.min(src.length, open + MARKDOWN_MAX_LABEL);
  let level = 0;
  let close = -1;
  let j = open;
  for (; j < limit; j++) {
    const char = src[j];
    if (char === '\\') {
      j++;
    } else if (char === '[') {
      level++;
    } else if (char === ']') {
      level--;
      if (level === 0) {
        close = j;
        break;
      }
    }
  }
  state.left -= j - open;
  if (close === -1 || src[close + 1] !== '(') {
    return null;
  }
  j = close + 2;
  while (src[j] === ' ' || src[j] === '\t') {
    j++;
  }
  /** @type {string} */
  let href;
  if (src[j] === '<') {
    const end = indexWithin(src, '>', j, j + MARKDOWN_MAX_URL, state);
    if (end === -1 || src.slice(j, end).includes('\n')) {
      return null;
    }
    href = src.slice(j + 1, end);
    j = end + 1;
  } else {
    let parens = 0;
    const startAt = j;
    while (j < src.length && j - startAt < MARKDOWN_MAX_URL) {
      const char = src[j];
      if (/\s/.test(char)) {
        break;
      }
      if (char === '(') {
        parens++;
      } else if (char === ')') {
        if (parens === 0) {
          break;
        }
        parens--;
      }
      j++;
    }
    state.left -= j - startAt;
    href = src.slice(startAt, j);
  }
  while (src[j] === ' ' || src[j] === '\t') {
    j++;
  }
  const quote = src[j];
  if (quote === '"' || quote === "'" || quote === '(') {
    const closer = quote === '(' ? ')' : quote;
    const end = indexWithin(src, closer, j + 1, j + MARKDOWN_MAX_URL, state);
    if (end === -1) {
      return null;
    }
    j = end + 1;
    while (src[j] === ' ' || src[j] === '\t') {
      j++;
    }
  }
  if (src[j] !== ')') {
    return null;
  }
  return { label: src.slice(open + 1, close), href, end: j + 1 };
}

/**
 * The bare URL rule of the markdown parser, for text shown as written.
 * @param {string} text
 * @returns {({kind: 'text', value: string}|{kind: 'link', href: string})[]}
 */
export function splitLinks(text) {
  /** @type {({kind: 'text', value: string}|{kind: 'link', href: string})[]} */
  const parts = [];
  let plain = 0;
  let from = 0;
  while (from < text.length) {
    const start = text.indexOf('http', from);
    if (start === -1) {
      break;
    }
    BARE_URL.lastIndex = start;
    const match = start > 0 && ALNUM.test(text[start - 1]) ? null : BARE_URL.exec(text);
    const url = match ? trimUrl(match[0]) : '';
    if (url === '' || safeHref(url) === null) {
      from = start + 1;
      continue;
    }
    if (start > plain) {
      parts.push({ kind: 'text', value: text.slice(plain, start) });
    }
    parts.push({ kind: 'link', href: url });
    plain = start + url.length;
    from = plain;
  }
  if (plain < text.length) {
    parts.push({ kind: 'text', value: text.slice(plain) });
  }
  return parts;
}

/** @typedef {{kind: 'text', value: string}|{kind: 'link', href: string}|{kind: 'code', value: string}|{kind: 'block', lang: string, text: string}} WrittenPart */

/**
 * Fenced blocks, code spans and bare URLs of text shown as written: the rest is left as typed.
 * A code block pasted after some words, or copied from a chat app that glues its fences to the
 * code, reads as a code span holding line breaks, which is shown as a block too.
 * @param {string} text
 * @returns {WrittenPart[]}
 */
export function splitWritten(text) {
  /** @type {WrittenPart[]} */
  const parts = [];
  const lines = text.split('\n');
  /** @type {string[]} */
  let prose = [];
  const flush = () => {
    if (prose.length > 0) {
      parts.push(...splitCodeSpans(prose.join('\n')));
      prose = [];
    }
  };
  let i = 0;
  while (i < lines.length) {
    if (closesSpan(prose, lines[i])) {
      prose.push(lines[i]);
      flush();
      i++;
      continue;
    }
    const fence = readFence(lines, i);
    if (fence === null) {
      prose.push(lines[i]);
      i++;
      continue;
    }
    if (!fence.closed && closesGlued(lines, i)) {
      prose.push(...lines.slice(i));
      break;
    }
    flush();
    parts.push({ kind: 'block', lang: fence.lang, text: fence.text });
    i = fence.next;
  }
  flush();
  return parts;
}

/**
 * Whether a bare fence line closes a code span opened at the end of an earlier line. A span
 * opener followed by more than a language name is prose mentioning backticks, so the line stays a
 * fence. Every bare fence line ends the prose, which keeps the rescans linear.
 * @param {string[]} prose
 * @param {string} line
 * @returns {boolean}
 */
function closesSpan(prose, line) {
  const fence = parseFenceOpen(line);
  if (prose.length === 0 || fence === null || fence.marker[0] !== '`' || fence.lang !== '') {
    return false;
  }
  const text = [...prose, line].join('\n');
  const span = codeSpans(text).at(-1);
  return (
    span !== undefined &&
    span.end >= text.length - line.length &&
    AT_MOST_A_WORD_TO_LINE_END.test(text.slice(span.start + span.run))
  );
}

/**
 * Whether the fence opened at start is closed by a run glued to the end of a later line.
 * @param {string[]} lines
 * @param {number} start
 * @returns {boolean}
 */
function closesGlued(lines, start) {
  if (!lines[start].trimStart().startsWith('`')) {
    return false;
  }
  const rest = lines.slice(start).join('\n');
  return codeSpans(rest)[0]?.start === rest.indexOf('`');
}

/**
 * @param {string} text
 * @returns {{start: number, end: number, run: number}[]} each span from its opening run to its closing one
 */
function codeSpans(text) {
  /** @type {{start: number, end: number, run: number}[]} */
  const spans = [];
  /** @type {ScanState} */
  const state = {
    memo: new Map(),
    left: MARKDOWN_WORK_PER_CHAR * text.length + MARKDOWN_WORK_BASE,
    meter: null,
    maxSpan: text.length,
  };
  let i = text.indexOf('`');
  while (i !== -1) {
    const run = backtickRun(text, i);
    const end = findBacktickEnd(text, i + run, run, state);
    if (end === -1) {
      i = text.indexOf('`', i + run);
      continue;
    }
    spans.push({ start: i, end, run });
    i = text.indexOf('`', end + run);
  }
  return spans;
}

/**
 * @param {string} text
 * @returns {WrittenPart[]}
 */
function splitCodeSpans(text) {
  /** @type {WrittenPart[]} */
  const parts = [];
  let plain = 0;
  for (const { start, end, run } of codeSpans(text)) {
    const raw = text.slice(start + run, end);
    const block = run >= MARKDOWN_MIN_FENCE_MARKS && raw.includes('\n');
    if (start > plain) {
      const before = text.slice(plain, start);
      parts.push(...splitLinks(block ? before.replace(/\n$/, '') : before));
    }
    parts.push(block ? spanBlock(raw) : { kind: 'code', value: codeSpanValue(raw) });
    plain = end + run;
    if (block && text[plain] === '\n') {
      plain++;
    }
  }
  if (plain < text.length) {
    parts.push(...splitLinks(text.slice(plain)));
  }
  return parts;
}

/**
 * A closing run alone on its line makes the span a fence, where a single word after the opening
 * run names the language. Glued to the code, the run leaves that word as code.
 * @param {string} raw the text between the backtick runs
 * @returns {WrittenPart}
 */
function spanBlock(raw) {
  const lines = raw.split('\n');
  let lang = '';
  if (lines[lines.length - 1].trim() === '') {
    lines.pop();
    if (!/\s/.test(lines[0].trim())) {
      lang = lines[0].trim();
      lines.shift();
    }
  } else if (lines[0].trim() === '') {
    lines.shift();
  }
  return { kind: 'block', lang, text: lines.join('\n') };
}
