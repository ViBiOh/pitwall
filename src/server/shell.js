import { spawn } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';
import {
  DEFAULT_SHELL,
  SHELL_DRAIN_MS,
  SHELL_LEFTOVER_PROBE_MS,
  SHELL_KILL_GRACE_MS,
  SHELL_NAMES,
  SHELL_OUTPUT_CUT_LOOKBACK_BYTES,
  SHELL_OUTPUT_MAX_BYTES,
  SHELL_TIMEOUT_MS,
  UNPRINTABLE_ALL_RE,
} from './constants.js';
import { buildShellEnv } from './env.js';

/**
 * @typedef {object} ShellResult
 * @property {string} stdout
 * @property {string} stderr
 * @property {number | null} exitCode   null when a signal ended the shell or it never started
 * @property {string | null} signal
 * @property {boolean} timedOut
 * @property {boolean} cancelled
 * @property {boolean} truncated        either stream lost its middle
 * @property {number} durationMs
 */
/** @typedef {{promise: Promise<ShellResult>, kill: () => void}} ShellRun */
/** @typedef {{run: (command: string) => ShellRun, close: () => void}} ShellRunner */
/** @typedef {typeof createShellRunner} CreateShellRunner */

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
 * @param {Partial<ShellResult>} [overrides]
 * @returns {ShellResult} the result of a command that did not run, unless overrides say otherwise
 */
export function blankShellResult(overrides = {}) {
  return {
    stdout: '',
    stderr: '',
    exitCode: null,
    signal: null,
    timedOut: false,
    cancelled: false,
    truncated: false,
    durationMs: 0,
    ...overrides,
  };
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string} the user's shell when it is a known one given by an absolute path
 */
export function pickShell(env) {
  const wanted = env.SHELL;
  return typeof wanted === 'string' && isAbsolute(wanted) && SHELL_NAMES.includes(basename(wanted))
    ? wanted
    : DEFAULT_SHELL;
}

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
function createCollector(maxBytes) {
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

/**
 * Runs `!` commands for one session: as the user, in the session directory, outside Claude Code.
 * The shell gets a process group of its own and no terminal, so a password prompt fails instead
 * of reading from the terminal of the server, and a timeout or a cancel reaches every process it
 * started. A job a command left running in the background outlives the command but not the
 * session: close stops every group still alive.
 * @param {object} deps
 * @param {Record<string, string | undefined>} deps.env the environment of the session's Claude Code
 * @param {string} deps.cwd
 * @param {(text: string) => string} [deps.scrub]
 * @param {number} [deps.timeoutMs]
 * @param {number} [deps.killGraceMs]
 * @param {number} [deps.drainMs]
 * @param {number} [deps.probeMs] how often the groups left running are checked for members
 * @param {number} [deps.maxBytes] per stream
 * @param {() => number} [deps.now]
 * @param {typeof spawn} [deps.spawnChild]
 * @param {(pid: number, signal: NodeJS.Signals | 0) => void} [deps.killProcess]
 * @returns {ShellRunner}
 */
export function createShellRunner({
  env,
  cwd,
  scrub = (text) => text,
  timeoutMs = SHELL_TIMEOUT_MS,
  killGraceMs = SHELL_KILL_GRACE_MS,
  drainMs = SHELL_DRAIN_MS,
  probeMs = SHELL_LEFTOVER_PROBE_MS,
  maxBytes = SHELL_OUTPUT_MAX_BYTES,
  now = Date.now,
  spawnChild = spawn,
  killProcess = (pid, signal) => process.kill(pid, signal),
}) {
  const shell = pickShell(env);
  const shellEnv = buildShellEnv(env);
  /** @type {Set<number>} process groups of finished commands that still have members */
  const leftovers = new Set();
  /** @type {ReturnType<typeof setInterval> | null} */
  let probe = null;

  /**
   * @param {number} group
   * @param {NodeJS.Signals | 0} signal
   * @returns {boolean} false when the group is gone
   */
  function signalLeftover(group, signal) {
    try {
      killProcess(-group, signal);
      return true;
    } catch {
      return false;
    }
  }

  function forgetEmptyGroups() {
    for (const group of leftovers) {
      if (!signalLeftover(group, 0)) {
        leftovers.delete(group);
      }
    }
    if (leftovers.size === 0 && probe !== null) {
      clearInterval(probe);
      probe = null;
    }
  }

  /** @param {number} group */
  function keepLeftover(group) {
    if (!signalLeftover(group, 0)) {
      return;
    }
    leftovers.add(group);
    if (probe === null) {
      probe = setInterval(forgetEmptyGroups, probeMs);
      probe.unref();
    }
  }

  return {
    close() {
      forgetEmptyGroups();
      const groups = [...leftovers];
      leftovers.clear();
      for (const group of groups) {
        signalLeftover(group, 'SIGTERM');
      }
      if (groups.length > 0) {
        setTimeout(() => {
          for (const group of groups) {
            signalLeftover(group, 'SIGKILL');
          }
        }, killGraceMs).unref();
      }
    },

    run(command) {
      const startedAt = now();
      const stdout = createCollector(maxBytes);
      const stderr = createCollector(maxBytes);
      /** @type {(result: ShellResult) => void} */
      let settle = () => {};
      /** @type {Promise<ShellResult>} */
      const promise = new Promise((resolve) => {
        settle = resolve;
      });
      /** @type {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, import('node:stream').Readable> | null} */
      let child = null;
      let done = false;
      let stopping = false;
      let timedOut = false;
      let cancelled = false;
      /** @type {number | null} */
      let exitCode = null;
      /** @type {string | null} */
      let exitSignal = null;
      /** @type {ReturnType<typeof setTimeout>[]} */
      const timers = [];

      /** @param {NodeJS.Signals} signal */
      function signalGroup(signal) {
        if (child?.pid === undefined) {
          return;
        }
        try {
          killProcess(-child.pid, signal);
        } catch {
          // The group is gone already
        }
      }

      /** @param {unknown} [failure] the shell could not be started */
      function finish(failure) {
        if (done) {
          return;
        }
        done = true;
        for (const timer of timers) {
          clearTimeout(timer);
        }
        // What a stopped shell left behind in its group goes too
        if (stopping) {
          signalGroup('SIGKILL');
        } else if (child?.pid !== undefined) {
          keepLeftover(child.pid);
        }
        child?.stdout.destroy();
        child?.stderr.destroy();
        const out = stdout.finish();
        const err = stderr.finish();
        const code = /** @type {{code?: unknown}} */ (failure ?? {}).code;
        const reason = typeof code === 'string' ? code : String(failure);
        settle({
          stdout: scrub(out.text),
          stderr: scrub(
            failure === undefined ? err.text : `Could not run the command with ${shell}: ${reason}`,
          ),
          exitCode,
          signal: exitSignal,
          timedOut,
          cancelled,
          truncated: out.truncated || err.truncated,
          durationMs: now() - startedAt,
        });
      }

      function stop() {
        if (done || stopping) {
          return;
        }
        stopping = true;
        signalGroup('SIGTERM');
        timers.push(setTimeout(() => signalGroup('SIGKILL'), killGraceMs));
      }

      try {
        child = spawnChild(shell, ['-c', command], {
          cwd,
          env: shellEnv,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        finish(err);
        return { promise, kill: () => {} };
      }
      child.on('error', (err) => finish(err));
      child.stdout.on('data', (chunk) => stdout.add(chunk));
      child.stderr.on('data', (chunk) => stderr.add(chunk));
      child.on('exit', (code, signal) => {
        exitCode = code;
        exitSignal = signal;
        timers.push(setTimeout(() => finish(), drainMs));
      });
      child.on('close', () => finish());
      timers.push(
        setTimeout(() => {
          timedOut = true;
          stop();
        }, timeoutMs),
      );
      return {
        promise,
        kill() {
          if (!done && !stopping) {
            cancelled = true;
            stop();
          }
        },
      };
    },
  };
}
