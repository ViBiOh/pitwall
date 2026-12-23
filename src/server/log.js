import { UNPRINTABLE_ALL_RE } from './constants.js';
import { errorMessage } from './errors.js';

/**
 * @typedef {object} Logger
 * @property {(message: string) => void} debug
 * @property {(message: string) => void} info
 * @property {(message: string) => void} warn
 * @property {(message: string) => void} error
 */

// A message built from Claude Code's output or a client value must not forge log lines, drive
// the terminal that shows it, or hide text with bidirectional or zero width characters
/** @type {Record<string, string>} */
const NAMED_ESCAPES = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };
const BYTE_MAX = 0xff;

/** @param {string} char */
function escapeUnprintable(char) {
  const code = /** @type {number} */ (char.codePointAt(0));
  if (code > BYTE_MAX) {
    return `\\u{${code.toString(16)}}`;
  }
  return NAMED_ESCAPES[char] ?? `\\x${code.toString(16).padStart(2, '0')}`;
}

/**
 * @param {{debug?: boolean, out?: {write: (line: string) => unknown}, now?: () => number}} [options]
 * @returns {Logger}
 */
export function createLogger({ debug = false, out = process.stderr, now = Date.now } = {}) {
  /**
   * @param {string} level
   * @returns {(message: string) => void}
   */
  const writer = (level) => (message) => {
    out.write(
      `${new Date(now()).toISOString()} ${level} ${message.replace(UNPRINTABLE_ALL_RE, escapeUnprintable)}\n`,
    );
  };

  return {
    debug: debug ? writer('debug') : () => {},
    info: writer('info'),
    warn: writer('warn'),
    error: writer('error'),
  };
}

/**
 * An error that nothing else handles: its message is an error line, and its stack a debug line.
 * @param {Logger} log
 * @param {(text: string) => string} scrub
 * @param {string} what
 * @param {unknown} err
 */
export function logFailure(log, scrub, what, err) {
  log.error(`${what}: ${scrub(errorMessage(err))}`);
  log.debug(scrub(err instanceof Error ? (err.stack ?? '') : ''));
}
