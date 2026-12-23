import {
  BYTES_PER_KIB,
  BYTES_PER_MIB,
  CODE_POINT_DIGITS,
  COST_DECIMALS,
  HEX_RADIX,
  HOURS_PER_DAY,
  JUST_NOW_SECONDS,
  METER_DANGER_PERCENT,
  METER_WARN_PERCENT,
  MINUTES_PER_HOUR,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  ONE_LINE_MAX_CHARS,
  PRECISE_COST_DECIMALS,
  UUID_RE,
  SECOND_DECIMALS,
  SECONDS_PER_MINUTE,
  SUB_CENT_USD,
  TAG_RUN_MAX,
  TENTHS,
} from '../constants.js';

const INVISIBLE =
  /[\p{Cf}\p{Zl}\p{Zp}\uFE00-\uFE0F\u{E0100}-\u{E01EF}\u{E0000}-\u{E007F}]|\u2800|\u115F|\u1160|\u3164|\uFFA0/u;
const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
const EMOJI_MODIFIER = /^\p{Emoji_Modifier}$/u;
const KEYCAP_BASE = /^[0-9#*]$/;
const ZERO_WIDTH_NON_JOINER = '\u200C';
const ZERO_WIDTH_JOINER = '\u200D';
const SOFT_HYPHEN = '\u00AD';
const KEYCAP = '\u20E3';
const EMOJI_VARIATION = /^[\uFE0E\uFE0F]$/;
const BLACK_FLAG = '\u{1F3F4}';
const TAG_CANCEL = 0xe007f;
const TAG_FIRST = 0xe0020;
// Scripts whose words need the joiners to be spelled right; in Latin text they only hide characters.
const JOINER_SCRIPT =
  /^[\p{Script_Extensions=Arabic}\p{Script_Extensions=Syriac}\p{Script_Extensions=Devanagari}\p{Script_Extensions=Bengali}\p{Script_Extensions=Gurmukhi}\p{Script_Extensions=Gujarati}\p{Script_Extensions=Oriya}\p{Script_Extensions=Tamil}\p{Script_Extensions=Telugu}\p{Script_Extensions=Kannada}\p{Script_Extensions=Malayalam}\p{Script_Extensions=Sinhala}\p{Script_Extensions=Khmer}\p{Script_Extensions=Myanmar}]$/u;

/**
 * @param {string} point
 * @returns {boolean}
 */
function isTag(point) {
  const code = point.codePointAt(0) ?? 0;
  return code >= TAG_FIRST && code <= TAG_CANCEL;
}

/**
 * @param {string[]} points
 * @param {number} index
 * @returns {boolean} whether the tag character is part of a flag sequence: a black flag, tags, then the cancel tag
 */
function inFlagSequence(points, index) {
  let first = index;
  while (first > 0 && isTag(points[first - 1])) {
    first -= 1;
    if (index - first > TAG_RUN_MAX) {
      return false;
    }
  }
  if (points[first - 1] !== BLACK_FLAG) {
    return false;
  }
  let last = first;
  while (
    last < points.length &&
    isTag(points[last]) &&
    points[last].codePointAt(0) !== TAG_CANCEL &&
    last - first <= TAG_RUN_MAX
  ) {
    last += 1;
  }
  return (
    last - first >= 1 &&
    last - first <= TAG_RUN_MAX &&
    points[last]?.codePointAt(0) === TAG_CANCEL &&
    index <= last
  );
}

/**
 * @param {string[]} points
 * @param {number} index
 * @returns {boolean} whether an emoji, possibly with a variation selector or skin tone, ends right before the index
 */
function emojiBefore(points, index) {
  let cursor = index - 1;
  while (
    cursor >= 0 &&
    (EMOJI_VARIATION.test(points[cursor]) || EMOJI_MODIFIER.test(points[cursor]))
  ) {
    cursor -= 1;
  }
  return cursor >= 0 && PICTOGRAPHIC.test(points[cursor]);
}

/**
 * @param {string[]} points
 * @param {number} index
 * @returns {boolean} true for the invisible characters that ordinary text and emoji are spelled with
 */
function isOrdinary(points, index) {
  const char = points[index];
  const before = points[index - 1] ?? '';
  const after = points[index + 1] ?? '';
  if (char === SOFT_HYPHEN) {
    return true;
  }
  if (EMOJI_VARIATION.test(char)) {
    return PICTOGRAPHIC.test(before) || (KEYCAP_BASE.test(before) && after === KEYCAP);
  }
  if (char === ZERO_WIDTH_JOINER || char === ZERO_WIDTH_NON_JOINER) {
    if (char === ZERO_WIDTH_JOINER && emojiBefore(points, index) && PICTOGRAPHIC.test(after)) {
      return true;
    }
    return JOINER_SCRIPT.test(before) && JOINER_SCRIPT.test(after);
  }
  return isTag(char) && inFlagSequence(points, index);
}

/**
 * Makes characters that render as nothing visible as their code point, except the ones that ordinary text needs.
 * Bidi overrides and isolates are never excused.
 * @param {string} text
 * @returns {string}
 */
export function revealInvisible(text) {
  if (!INVISIBLE.test(text)) {
    return text;
  }
  const points = Array.from(text);
  return points
    .map((char, index) => {
      if (!INVISIBLE.test(char) || isOrdinary(points, index)) {
        return char;
      }
      const hex = /** @type {number} */ (char.codePointAt(0)).toString(HEX_RADIX).toUpperCase();
      return `⟨U+${hex.padStart(CODE_POINT_DIGITS, '0')}⟩`;
    })
    .join('');
}

/**
 * @param {number} millis
 * @returns {string}
 */
export function duration(millis) {
  if (millis < MS_PER_SECOND) {
    return `${Math.round(millis)} ms`;
  }
  const tenths = Math.round(millis / (MS_PER_SECOND / TENTHS)) / TENTHS;
  if (tenths < SECONDS_PER_MINUTE) {
    return `${tenths.toFixed(SECOND_DECIMALS)} s`;
  }
  const total = Math.round(millis / MS_PER_SECOND);
  return `${Math.floor(total / SECONDS_PER_MINUTE)}m ${total % SECONDS_PER_MINUTE}s`;
}

/**
 * @param {number} usd
 * @returns {string}
 */
export function cost(usd) {
  return usd < SUB_CENT_USD
    ? `$${usd.toFixed(PRECISE_COST_DECIMALS)}`
    : `$${usd.toFixed(COST_DECIMALS)}`;
}

/**
 * @param {number} timestamp
 * @param {number} now
 * @returns {string}
 */
export function relativeTime(timestamp, now) {
  const seconds = Math.max(0, Math.round((now - timestamp) / MS_PER_SECOND));
  if (seconds < JUST_NOW_SECONDS) {
    return 'just now';
  }
  const minutes = Math.round(seconds / SECONDS_PER_MINUTE);
  if (minutes < MINUTES_PER_HOUR) {
    return `${minutes}m ago`;
  }
  const hours = Math.round(minutes / MINUTES_PER_HOUR);
  if (hours < HOURS_PER_DAY) {
    return `${hours}h ago`;
  }
  return `${Math.round(hours / HOURS_PER_DAY)}d ago`;
}

/**
 * @param {string} path
 * @param {string} cwd
 * @returns {string}
 */
export function relPath(path, cwd) {
  const root = cwd.endsWith('/') ? cwd.slice(0, -1) : cwd;
  if (path === root) {
    return '.';
  }
  return root !== '' && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

/**
 * @param {number} count
 * @param {string} noun regular noun, the plural adds an s
 * @returns {string}
 */
export function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * @param {number|null} recentMs null while the server limits are not loaded; the span after its last change in which the server calls a session recently active
 * @returns {string}
 */
export function recentlyActiveMessage(recentMs) {
  if (recentMs === null) {
    return 'This session was recently active, maybe in a terminal.';
  }
  const minutes = Math.max(1, Math.round(recentMs / MS_PER_MINUTE));
  return `This session was active in the last ${plural(minutes, 'minute')}, maybe in a terminal.`;
}

/**
 * @param {string} text
 * @param {number} [max] in code points
 * @returns {string}
 */
export function oneLine(text, max = ONE_LINE_MAX_CHARS) {
  const points = [...text.replace(/\s+/g, ' ').trim()];
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : points.join('');
}

/**
 * @param {string} raw
 * @returns {string|null}
 */
export function safeHref(raw) {
  if (raw === '' || raw !== raw.trim() || /\p{Cc}/u.test(raw)) {
    return null;
  }
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? raw : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} href
 * @returns {string|null} the host a link leads to, as the browser reads it
 */
export function hostOf(href) {
  try {
    return new URL(href).host;
  } catch {
    return null;
  }
}

/**
 * @param {number} value
 * @returns {string} at most one decimal, without a trailing .0
 */
function roundTenths(value) {
  return String(Math.round(value * TENTHS) / TENTHS);
}

/**
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (bytes < BYTES_PER_KIB) {
    return `${bytes} B`;
  }
  return bytes < BYTES_PER_MIB
    ? `${roundTenths(bytes / BYTES_PER_KIB)} KB`
    : `${roundTenths(bytes / BYTES_PER_MIB)} MB`;
}

const COMPACT_COUNT = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/**
 * Single quotes keep every character of the path literal in bash and zsh; a quote inside the path
 * closes the quoting, adds an escaped quote and opens it again.
 * @param {string} cwd absolute real path of the session directory
 * @param {string} sessionId
 * @param {string} command the resume command of the harness, which takes the session id last
 * @returns {string|null} null when the id is not a session id, so nothing else reaches the shell
 */
export function resumeCommand(cwd, sessionId, command) {
  if (!UUID_RE.test(sessionId) || !cwd.startsWith('/')) {
    return null;
  }
  return `cd '${cwd.replaceAll("'", "'\\''")}' && ${command} ${sessionId}`;
}

/**
 * @param {import('../../../protocol.js').ContextUsage} usage
 * @returns {string}
 */
export function contextLabel({ percentage, totalTokens, maxTokens }) {
  return `${percentage}% of the context used (${COMPACT_COUNT.format(totalTokens)} of ${COMPACT_COUNT.format(maxTokens)} tokens)`;
}

/**
 * @param {number} percentage
 * @returns {'ok'|'warn'|'danger'}
 */
export function meterLevel(percentage) {
  if (percentage >= METER_DANGER_PERCENT) {
    return 'danger';
  }
  return percentage >= METER_WARN_PERCENT ? 'warn' : 'ok';
}

/**
 * Rounded up, so the last minute before a reset reads 1m.
 * @param {number} millis
 * @returns {string}
 */
export function timeLeft(millis) {
  const minutes = Math.ceil(millis / MS_PER_MINUTE);
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  if (hours >= HOURS_PER_DAY) {
    return `${Math.floor(hours / HOURS_PER_DAY)}d ${hours % HOURS_PER_DAY}h`;
  }
  return hours > 0 ? `${hours}h ${minutes % MINUTES_PER_HOUR}m` : `${minutes}m`;
}

const RESET_TIME = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

/**
 * @param {number} timestamp
 * @returns {string} the weekday and local time, which is enough for a reset within a week
 */
export function resetTime(timestamp) {
  return RESET_TIME.format(timestamp);
}

/** @type {Record<string, string>} */
export const MODE_LABELS = {
  default: 'Ask first',
  acceptEdits: 'Accept edits',
  plan: 'Plan',
  auto: 'Auto',
  dontAsk: "Don't ask",
  bypassPermissions: 'Bypass permissions',
};

/** @type {Record<string, string>} */
export const MODE_HINTS = {
  default: 'Asks before editing files or running commands',
  acceptEdits: 'Edits files without asking, still asks before running commands',
  plan: 'Reads and plans only, nothing changes until you approve the plan',
  auto: 'A classifier approves or denies each request, so you are rarely asked',
  dontAsk: 'Never asks: anything not already allowed is denied',
  bypassPermissions: 'Skips every permission check, use with care',
};

// Only the states that stop the page from working need a sentence
export const CONNECTION_LABELS = {
  connecting: { short: 'Connecting' },
  open: { short: 'Connected' },
  reconnecting: { short: 'Reconnecting' },
  unauthorized: { short: 'Signed out' },
  refused: { short: 'Too many tabs', long: 'Too many tabs open on this server' },
};

/** @type {Record<import('../../../protocol.js').SessionStatus, string>} */
export const STATUS_LABELS = {
  idle: 'Idle',
  running: 'Running',
  awaiting: 'Needs you',
  background: 'Idle',
  failed: 'Failed',
};
