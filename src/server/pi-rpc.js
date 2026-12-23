import { PI_EXIT_GRACE_MS } from './constants.js';
import { createInputQueue } from './input-queue.js';
import { isRecord } from './record.js';

/** @typedef {Pick<import('node:child_process').ChildProcessWithoutNullStreams, 'stdin' | 'stdout' | 'stderr' | 'kill' | 'once'>} PiChild */
/** @typedef {Record<string, unknown>} PiRecord */

/**
 * The RPC mode of one pi process: commands on stdin, and responses and events on stdout, one JSON
 * record per line. Lines are split on LF only, as a JSON string may hold U+2028 and U+2029.
 * @param {object} deps
 * @param {PiChild} deps.child
 * @param {(line: string) => void} deps.onStderr also gets the stdout lines that are not JSON records
 * @param {(record: PiRecord) => boolean} [deps.claim] takes an event out of `events`; it runs in
 * the order pi wrote, so it sees what pi sent while a command ran before the command's response
 */
export function createPiRpc({ child, onStderr, claim = () => false }) {
  /** @type {ReturnType<typeof createInputQueue<PiRecord>>} */
  const events = createInputQueue();
  /** @type {Map<string, {resolve: (data: unknown) => void, reject: (err: Error) => void}>} */
  const pending = new Map();
  let nextId = 0;
  let closing = false;
  let exited = false;
  let partial = '';
  let partialErr = '';

  /** @param {string} line */
  function onLine(line) {
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (text === '') {
      return;
    }
    let record;
    try {
      record = JSON.parse(text);
    } catch {
      onStderr(text);
      return;
    }
    if (!isRecord(record)) {
      onStderr(text);
    } else if (record.type === 'response' && typeof record.id === 'string') {
      settle(record.id, record);
    } else if (record.type !== 'response' && !claim(record)) {
      events.push(record);
    }
  }

  /**
   * @param {string} requestId
   * @param {PiRecord} response
   */
  function settle(requestId, response) {
    const waiting = pending.get(requestId);
    pending.delete(requestId);
    if (response.success === true) {
      waiting?.resolve(response.data);
    } else {
      const reason = typeof response.error === 'string' ? response.error : 'pi refused the command';
      waiting?.reject(new Error(reason));
    }
  }

  /** @param {Error} err */
  function end(err) {
    exited = true;
    for (const waiting of pending.values()) {
      waiting.reject(err);
    }
    pending.clear();
  }

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (/** @type {string} */ chunk) => {
    const lines = (partial + chunk).split('\n');
    partial = /** @type {string} */ (lines.pop());
    lines.forEach(onLine);
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (/** @type {string} */ chunk) => {
    const lines = (partialErr + chunk).split('\n');
    partialErr = /** @type {string} */ (lines.pop());
    lines.filter((line) => line.trim() !== '').forEach(onStderr);
  });
  // A write after pi died fails with EPIPE; the exit reports the failure
  child.stdin.on('error', () => {});
  child.once('error', (err) => {
    end(err);
    events.fail(err);
  });
  child.once('close', (code, signal) => {
    onLine(partial);
    partial = '';
    end(new Error('pi exited'));
    if (closing || code === 0) {
      events.close();
    } else {
      events.fail(new Error(`pi exited with ${signal ?? `code ${code}`}`));
    }
  });

  /** @param {PiRecord} record */
  function write(record) {
    if (!exited && !closing) {
      child.stdin.write(`${JSON.stringify(record)}\n`);
    }
  }

  /**
   * @param {PiRecord} command
   * @returns {Promise<unknown>} the data of a successful response
   */
  function request(command) {
    if (exited || closing) {
      return Promise.reject(new Error('pi is not running'));
    }
    nextId += 1;
    const requestId = String(nextId);
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      write({ ...command, id: requestId });
    });
  }

  return {
    /** Events and extension UI requests; ends when pi exits, and throws when it failed */
    events: events.iterable,

    request,

    /**
     * Runs a prompt that an extension command handles, as /mcp does, which pi answers once the
     * command is done.
     * @param {string} message
     * @returns {Promise<void>} rejects when pi took the message for anything but a command
     */
    async runCommand(message) {
      const data = await request({ type: 'prompt', message });
      if (!isRecord(data) || data.disposition !== 'handled') {
        throw new Error(`pi did not run ${message}`);
      }
    },

    /** @param {PiRecord} record a record pi does not answer, such as an extension UI response */
    send: write,

    // pi finishes its pending work once its stdin ends
    close() {
      if (closing || exited) {
        return;
      }
      closing = true;
      child.stdin.end();
      const killAfterGrace = (/** @type {NodeJS.Signals} */ signal, then = () => {}) =>
        setTimeout(() => {
          if (!exited) {
            child.kill(signal);
            then();
          }
        }, PI_EXIT_GRACE_MS).unref();
      killAfterGrace('SIGTERM', () => killAfterGrace('SIGKILL'));
    },
  };
}
