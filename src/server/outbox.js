import { MAX_QUEUED_BYTES, MAX_QUEUED_MESSAGES } from './constants.js';
import { DomainError } from './errors.js';
import { toContent } from './images.js';
import { blankShellResult } from './shell.js';
import { shellContent } from './shell-tags.js';

/** @typedef {import('../protocol.js').ImageAttachment} ImageAttachment */
/** @typedef {import('./event-log.js').EventInput} EventInput */
/** @typedef {import('./shell.js').ShellResult} ShellResult */
/** @typedef {import('./shell.js').ShellRunner} ShellRunner */
/**
 * A message the server keeps until Claude Code is done with what came before it: a `!` command,
 * or a message sent after one that has not run yet.
 * @typedef {{kind: 'shell', uuid: string, command: string, bytes: number}
 *   | {kind: 'message', uuid: string, text: string, images: ImageAttachment[], bytes: number}} HeldItem
 */
/** @typedef {{uuid: string, command: string, kill: () => void, cancelled: boolean}} RunningShell */

const neverRan = () => blankShellResult({ cancelled: true });

/**
 * @param {string} text
 * @param {ImageAttachment[]} images
 * @returns {number}
 */
const payloadBytes = (text, images) =>
  images.reduce((sum, image) => sum + image.data.length, Buffer.byteLength(text));

/** @param {ShellResult} result */
function shellOutcome({ exitCode, signal, timedOut, cancelled }) {
  if (cancelled) {
    return 'cancelled';
  }
  if (timedOut) {
    return 'timed out';
  }
  return exitCode === null ? `signal ${signal ?? 'unknown'}` : `exit ${exitCode}`;
}

/**
 * What the server keeps back from Claude Code: a `!` command waits for everything sent before it,
 * and whatever is sent after it waits for its output, which goes to Claude as one message once the
 * command ends.
 * @param {object} deps
 * @param {ShellRunner} deps.runner
 * @param {(event: EventInput) => void} deps.append adds an event to the session log
 * @param {(uuid: string, content: unknown) => void} deps.deliver hands a message to Claude Code
 * @param {() => boolean} deps.claudeIdle nothing is outstanding on the Claude Code side and the session is open
 * @param {() => void} deps.onChange
 * @param {() => void} deps.onActivity
 * @param {(title: string) => void} deps.trace
 * @param {(title: string, err: unknown) => void} deps.traceFailure
 */
export function createOutbox({
  runner,
  append,
  deliver,
  claudeIdle,
  onChange,
  onActivity,
  trace,
  traceFailure,
}) {
  /** @type {HeldItem[]} oldest first; Claude Code has not seen them */
  let held = [];
  /** @type {RunningShell | null} */
  let running = null;
  /** @type {number[]} bytes of every message that waits for its turn, oldest first */
  let queuedSizes = [];

  /**
   * @param {string} uuid
   * @param {unknown} content
   * @param {number} bytes
   */
  function release(uuid, content, bytes) {
    queuedSizes.push(bytes);
    deliver(uuid, content);
  }

  // Messages up to the next command go to Claude Code, which keeps them in order behind its work
  function releaseMessages() {
    while (held[0]?.kind === 'message') {
      const item = /** @type {Extract<HeldItem, {kind: 'message'}>} */ (held.shift());
      release(item.uuid, toContent(item.text, item.images), item.bytes);
    }
  }

  /** @param {Extract<HeldItem, {kind: 'shell'}>} item */
  function startShell({ uuid, command }) {
    const { promise, kill } = runner.run(command);
    const current = { uuid, command, kill, cancelled: false };
    running = current;
    onChange();
    promise.then(
      (result) => shellDone(current, result),
      (err) => {
        traceFailure('shell failed', err);
        shellDone(current, neverRan());
      },
    );
  }

  /**
   * @param {RunningShell} current
   * @param {ShellResult} result
   */
  function shellDone(current, result) {
    if (running !== current) {
      return;
    }
    running = null;
    // A command that ended right before the interrupt reached it still counts as cancelled
    const final = { ...result, cancelled: result.cancelled || current.cancelled };
    append({ type: 'shell_result', uuid: current.uuid, ...final });
    trace(`shell ${shellOutcome(final)}`);
    if (!final.cancelled) {
      const content = shellContent(current.command, result);
      const bytes = content.reduce((sum, block) => sum + Buffer.byteLength(block.text), 0);
      release(current.uuid, content, bytes);
      releaseMessages();
    }
    onActivity();
    drain();
  }

  function cancelHeldShells() {
    const shells = held.filter((item) => item.kind === 'shell');
    held = held.filter((item) => item.kind !== 'shell');
    for (const { uuid } of shells) {
      append({ type: 'shell_result', uuid, ...neverRan() });
    }
  }

  /**
   * Claude Code takes every message it is given at once and folds them into its turns, so a
   * command can only wait for it here: it starts once nothing is outstanding.
   */
  function drain() {
    if (!claudeIdle() || running !== null) {
      return;
    }
    const head = held[0];
    if (head?.kind === 'message') {
      releaseMessages();
    } else if (head?.kind === 'shell') {
      held.shift();
      startShell(head);
    }
  }

  return {
    get running() {
      return running !== null;
    },

    get heldCount() {
      return held.length;
    },

    /** Messages given to Claude Code that its own count has not dropped yet */
    get waitingCount() {
      return queuedSizes.length;
    },

    /**
     * Held messages count apart from the ones Claude Code reports.
     * @param {string} text
     * @param {ImageAttachment[]} images
     */
    assertRoom(text, images) {
      const sizes = [...queuedSizes, ...held.map((item) => item.bytes)];
      const queuedBytes = sizes.reduce((sum, size) => sum + size, 0);
      if (
        sizes.length >= MAX_QUEUED_MESSAGES ||
        queuedBytes + payloadBytes(text, images) > MAX_QUEUED_BYTES
      ) {
        throw new DomainError(
          'queue_full',
          'Too many messages are waiting for Claude Code; wait for the current turn',
        );
      }
    },

    /**
     * @param {string} uuid
     * @param {string} command
     */
    holdShell(uuid, command) {
      held.push({ kind: 'shell', uuid, command, bytes: payloadBytes(command, []) });
    },

    /**
     * @param {string} uuid
     * @param {string} text
     * @param {ImageAttachment[]} images
     */
    sendMessage(uuid, text, images) {
      const bytes = payloadBytes(text, images);
      if (held.length > 0 || running !== null) {
        held.push({ kind: 'message', uuid, text, images, bytes });
      } else {
        release(uuid, toContent(text, images), bytes);
      }
    },

    drain,

    /**
     * Kills the running command and drops what the server holds.
     * @returns {number} the messages dropped
     */
    cancelAll() {
      if (running) {
        running.cancelled = true;
        running.kill();
      }
      const dropped = held.filter((item) => item.kind === 'message').length;
      cancelHeldShells();
      held = [];
      return dropped;
    },

    /**
     * Claude Code folds queued messages into a turn, so only its own count says what still waits.
     * @param {number | null} waiting
     */
    dropAnswered(waiting) {
      const keep = waiting ?? Math.max(0, queuedSizes.length - 1);
      queuedSizes = queuedSizes.slice(Math.max(0, queuedSizes.length - keep));
    },

    forgetQueued() {
      queuedSizes = [];
    },

    fail() {
      if (running) {
        running.kill();
        append({ type: 'shell_result', uuid: running.uuid, ...neverRan() });
        running = null;
      }
      cancelHeldShells();
      held = [];
    },

    close() {
      running?.kill();
      running = null;
      held = [];
    },
  };
}
