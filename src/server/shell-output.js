import { SHELL_OUTPUT_CUT_LOOKBACK_BYTES, UNPRINTABLE_ALL_RE } from './constants.js';

// Built from the code points: a regular expression literal with control characters is linted
const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);
// CSI, OSC (ended by BEL or ST), DCS/SOS/PM/APC strings, then the two character escapes
const ANSI_RE = new RegExp(
  `${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)?|[PX^_][^${ESC}]*(?:${ESC}\\\\)?|[ -/]*[0-~])`,
  'g',
);
const CONTINUATION_MASK = 0xc0;
const CONTINUATION_BYTE = 0x80;
const NEWLINE = 0x0a;
// Lead bytes of UTF-8 sequences of two, three and four bytes; a longer one is never valid
const LEAD_TWO = 0xc0;
const LEAD_THREE = 0xe0;
const LEAD_FOUR = 0xf0;
const TWO_BYTE_SEQUENCE = 2;
const THREE_BYTE_SEQUENCE = 3;
const MAX_SEQUENCE_BYTES = 4;

/**
 * Terminal output made readable as plain text: escape sequences go, a carriage return keeps what
 * a terminal would show of its line, and only newlines and tabs stay of the control characters.
 * @param {string} text
 * @returns {string}
 */
export function cleanOutput(text) {
  return text
    .replace(ANSI_RE, '')
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => {
      // A carriage return that ends the line moves the cursor without overwriting anything
      const shown = line.replace(/\r+$/, '');
      return shown.slice(shown.lastIndexOf('\r') + 1);
    })
    .join('\n')
    .replace(UNPRINTABLE_ALL_RE, (char) => (char === '\n' || char === '\t' ? char : ''));
}

/**
 * @param {number} byte
 * @returns {number} the length of the UTF-8 sequence this byte starts
 */
function sequenceLength(byte) {
  if (byte >= LEAD_FOUR) {
    return MAX_SEQUENCE_BYTES;
  }
  if (byte >= LEAD_THREE) {
    return THREE_BYTE_SEQUENCE;
  }
  return byte >= LEAD_TWO ? TWO_BYTE_SEQUENCE : 1;
}

/**
 * The kept head of a cut output, ending at its last line end when there is one near the cut, else
 * before a character the cut split.
 * @param {Buffer} bytes
 * @returns {Buffer}
 */
function headBeforeCut(bytes) {
  const newline = bytes.lastIndexOf(NEWLINE);
  if (newline !== -1 && bytes.length - newline <= SHELL_OUTPUT_CUT_LOOKBACK_BYTES) {
    return bytes.subarray(0, newline);
  }
  for (let back = 1; back <= Math.min(MAX_SEQUENCE_BYTES, bytes.length); back++) {
    const lead = bytes.length - back;
    if ((bytes[lead] & CONTINUATION_MASK) !== CONTINUATION_BYTE) {
      return lead + sequenceLength(bytes[lead]) > bytes.length ? bytes.subarray(0, lead) : bytes;
    }
  }
  return bytes;
}

/**
 * The kept tail of a cut output, starting after its first line end when there is one near the
 * cut, else after the end of a character the cut split.
 * @param {Buffer} bytes
 * @returns {Buffer}
 */
function tailAfterCut(bytes) {
  const newline = bytes.indexOf(NEWLINE);
  if (newline !== -1 && newline < SHELL_OUTPUT_CUT_LOOKBACK_BYTES) {
    return bytes.subarray(newline + 1);
  }
  let start = 0;
  while (start < bytes.length && (bytes[start] & CONTINUATION_MASK) === CONTINUATION_BYTE) {
    start += 1;
  }
  return bytes.subarray(start);
}

/**
 * Keeps the first and the last bytes and only counts the rest, so a command that prints without
 * end neither fills the memory nor gets stopped by a full pipe.
 * @param {number} maxBytes
 */
export function createOutputCollector(maxBytes) {
  const half = Math.floor(maxBytes / 2);
  /** @type {Buffer[]} */
  const head = [];
  let headBytes = 0;
  /** @type {Buffer[]} */
  const tail = [];
  let tailBytes = 0;
  let total = 0;

  return {
    /** @param {Buffer} chunk */
    add(chunk) {
      total += chunk.length;
      let rest = chunk;
      if (headBytes < half) {
        const taken = rest.subarray(0, half - headBytes);
        head.push(taken);
        headBytes += taken.length;
        rest = rest.subarray(taken.length);
      }
      if (rest.length === 0) {
        return;
      }
      tail.push(rest);
      tailBytes += rest.length;
      while (tail.length > 1 && tailBytes - tail[0].length >= half) {
        tailBytes -= /** @type {Buffer} */ (tail.shift()).length;
      }
    },
    /** @returns {{text: string, truncated: boolean}} */
    finish() {
      const first = Buffer.concat(head);
      let last = Buffer.concat(tail);
      if (last.length > half) {
        last = last.subarray(last.length - half);
      }
      const omitted = total - first.length - last.length;
      if (first.includes(0) || last.includes(0)) {
        return { text: `[binary output, ${total} bytes]`, truncated: false };
      }
      if (omitted === 0) {
        return {
          text: cleanOutput(Buffer.concat([first, last]).toString('utf8')),
          truncated: false,
        };
      }
      const kept = headBeforeCut(first);
      const rest = tailAfterCut(last);
      return {
        text: `${cleanOutput(kept.toString('utf8'))}\n… [${total - kept.length - rest.length} bytes omitted]\n${cleanOutput(rest.toString('utf8'))}`,
        truncated: true,
      };
    },
  };
}
