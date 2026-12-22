import { MARKDOWN_MIN_FENCE_MARKS } from '../constants.js';
import { parseFenceOpen, readFence } from './markdown.js';
import {
  backtickRun,
  codeSpanValue,
  createScanState,
  findBacktickEnd,
  splitLinks,
} from './markdown-inline.js';

const AT_MOST_A_WORD_TO_LINE_END = /^[ \t]*[^\s`]*[ \t]*\n/;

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
  const state = createScanState(text.length, null, text.length);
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
