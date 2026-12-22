import {
  MARKDOWN_MAX_DEPTH,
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

/** @typedef {{memo: Map<string, {from: number, end: number}>, left: number, meter: WorkMeter|null, maxSpan: number}} ScanState */
/** @typedef {{work: number, budget: number, spans: number}} WorkMeter */

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const ALNUM = /[A-Za-z0-9]/;
const AUTOLINK = new RegExp(`<(https?://[^\\s<>]{1,${MARKDOWN_MAX_URL}})>`, 'y');
const SPECIAL = /[\\\n`<[!*_~]|https?:\/\//g;
const BARE_URL = new RegExp(`https?://[^\\s<]{1,${MARKDOWN_MAX_URL}}`, 'y');

/**
 * @param {string} raw the text between the backtick runs of a code span
 * @returns {string}
 */
export function codeSpanValue(raw) {
  const value = raw.replace(/\n/g, ' ');
  if (value.length > 2 && value.startsWith(' ') && value.endsWith(' ') && value.trim() !== '') {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * @param {number} length of the text to scan, which sets the work budget
 * @param {WorkMeter|null} meter
 * @param {number} maxSpan the farthest a delimiter looks for its partner
 * @returns {ScanState}
 */
export function createScanState(length, meter, maxSpan) {
  return {
    memo: new Map(),
    left: MARKDOWN_WORK_PER_CHAR * length + MARKDOWN_WORK_BASE,
    meter,
    maxSpan,
  };
}

/**
 * @param {string} src
 * @param {WorkMeter|null} meter
 * @param {number} [depth]
 * @param {boolean} [inLink]
 * @returns {Inline[]}
 */
export function parseInline(src, meter, depth = 0, inLink = false) {
  if (depth > MARKDOWN_MAX_DEPTH) {
    return [{ type: 'text', value: src }];
  }
  const state = createScanState(src.length, meter, MARKDOWN_MAX_SPAN);
  const budget = MARKDOWN_WORK_PER_CHAR * src.length + MARKDOWN_WORK_BASE;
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
export function backtickRun(src, position) {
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
export function findBacktickEnd(src, from, run, state) {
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
