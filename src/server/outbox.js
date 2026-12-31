import { MAX_QUEUED_BYTES, MAX_QUEUED_MESSAGES } from './constants.js';
import { payloadBytes, toContent } from './attachments.js';
import { DomainError } from './errors.js';
import { blankShellResult, shellOutcome } from './shell-result.js';
import { shellContent } from './shell-tags.js';

/** @typedef {import('../protocol.js').Attachment} Attachment */
/** @typedef {import('./event-log.js').EventInput} EventInput */
/** @typedef {import('./shell-result.js').ShellResult} ShellResult */
/** @typedef {import('./shell.js').ShellRunner} ShellRunner */
/**
 * A message the server keeps until the agent is done with what came before it: a `!` command,
 * or a message sent after one that has not run yet.
 * @typedef {{kind: 'shell', uuid: string, command: string, bytes: number}
 *   | {kind: 'message', uuid: string, text: string, attachments: Attachment[], bytes: number}} HeldItem
 */
/** @typedef {{uuid: string, command: string, kill: () => void, cancelled: boolean}} RunningShell */
/**
 * A message the agent was given and has not been seen to take.
 * @typedef {object} SentItem
 * @property {string} uuid
 * @property {number} bytes
 * @property {boolean} queued the agent reported it as queued
 * @property {boolean} wantedNow it was asked to go now before the agent reported it
 */

const neverRan = () => blankShellResult({ cancelled: true });

/**
 * What the server keeps back from the agent: a `!` command waits for everything sent before it,
 * and whatever is sent after it waits for its output, which goes to the agent as one message
 * once the command ends.
 * @param {object} deps
 * @param {ShellRunner} deps.runner
 * @param {(event: EventInput) => void} deps.append adds an event to the session log
 * @param {(uuid: string, content: unknown) => void} deps.deliver hands a message to the agent
 * @param {() => boolean} deps.agentIdle nothing is outstanding on the agent side and the session is open
 * @param {() => void} deps.onChange
 * @param {() => void} deps.onActivity
 * @param {(title: string) => void} deps.trace
 * @param {(title: string, err: unknown) => void} deps.traceFailure
 */
export function createOutbox({
  runner,
  append,
  deliver,
  agentIdle,
  onChange,
  onActivity,
  trace,
  traceFailure,
}) {
  /** @type {HeldItem[]} oldest first; the agent has not seen them */
  let held = [];
  /** @type {RunningShell | null} */
  let running = null;
  /** @type {SentItem[]} oldest first */
  let sent = [];
  // The agent says what becomes of each message, so its counts are not needed
  let reports = false;

  /**
   * @param {string} uuid
   * @param {unknown} content
   * @param {number} bytes
   */
  function release(uuid, content, bytes) {
    sent.push({ uuid, bytes, queued: false, wantedNow: false });
    deliver(uuid, content);
  }

  // Messages up to the next command go to the agent, which keeps them in order behind its work
  function releaseMessages() {
    while (held[0]?.kind === 'message') {
      const item = /** @type {Extract<HeldItem, {kind: 'message'}>} */ (held.shift());
      release(item.uuid, toContent(item.text, item.attachments), item.bytes);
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
   * The agent takes every message it is given at once and folds them into its turns, so a
   * command can only wait for it here: it starts once nothing is outstanding.
   */
  function drain() {
    if (!agentIdle() || running !== null) {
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

    /**
     * An agent that does not report on each message works on the first one still in line.
     * @param {boolean} turnActive
     * @returns {number} the messages and commands behind the running turn or command
     */
    queuedCount(turnActive) {
      const unreported = turnActive ? Math.max(0, sent.length - 1) : 0;
      const atAgent = reports ? sent.filter((item) => item.queued).length : unreported;
      return atAgent + held.length;
    },

    /** @returns {{uuid: string, held: boolean}[]} the messages known to wait, oldest first; held: the agent has not been given it */
    waitingMessages() {
      return [
        ...sent.filter((item) => item.queued).map(({ uuid }) => ({ uuid, held: false })),
        ...held.filter((item) => item.kind === 'message').map(({ uuid }) => ({ uuid, held: true })),
      ];
    },

    /**
     * @param {string} uuid
     * @param {boolean} queued false once the agent took the message or dropped it
     * @returns {boolean} the message was asked to go now while its report was on the way
     */
    reported(uuid, queued) {
      reports = true;
      const item = sent.find((candidate) => candidate.uuid === uuid);
      if (item === undefined) {
        return false;
      }
      if (!queued) {
        sent = sent.filter((candidate) => candidate !== item);
        return false;
      }
      item.queued = true;
      const wanted = item.wantedNow;
      item.wantedNow = false;
      return wanted;
    },

    /**
     * The agent ignores the request for a message it has not queued yet, so one still on its way
     * is remembered until its report.
     * @param {string} uuid
     * @returns {boolean} the agent has it queued and can be asked now
     */
    wantNow(uuid) {
      const item = sent.find((candidate) => candidate.uuid === uuid);
      if (item === undefined) {
        return false;
      }
      item.wantedNow = !item.queued;
      return item.queued;
    },

    /**
     * Held messages count apart from the ones the agent reports.
     * @param {string} text
     * @param {Attachment[]} attachments
     */
    assertRoom(text, attachments) {
      const sizes = [...sent, ...held].map((item) => item.bytes);
      const queuedBytes = sizes.reduce((sum, size) => sum + size, 0);
      if (
        sizes.length >= MAX_QUEUED_MESSAGES ||
        queuedBytes + payloadBytes(text, attachments) > MAX_QUEUED_BYTES
      ) {
        throw new DomainError(
          'queue_full',
          'Too many messages are waiting for the agent; wait for the current turn',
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
     * @param {Attachment[]} attachments
     */
    sendMessage(uuid, text, attachments) {
      const bytes = payloadBytes(text, attachments);
      if (held.length > 0 || running !== null) {
        held.push({ kind: 'message', uuid, text, attachments, bytes });
      } else {
        release(uuid, toContent(text, attachments), bytes);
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
     * The agent folds queued messages into a turn, so only its own count says what still waits.
     * @param {number | null} waiting
     */
    dropAnswered(waiting) {
      if (reports) {
        return;
      }
      const keep = waiting ?? Math.max(0, sent.length - 1);
      sent = sent.slice(Math.max(0, sent.length - keep));
    },

    forgetQueued() {
      sent = [];
    },

    fail() {
      if (running) {
        running.kill();
        append({ type: 'shell_result', uuid: running.uuid, ...neverRan() });
        running = null;
      }
      cancelHeldShells();
      held = [];
      sent = [];
    },

    close() {
      running?.kill();
      running = null;
      held = [];
      runner.close();
    },
  };
}
