import { errorMessage } from './errors.js';
import { blocksOf, plainText } from './pi-content.js';
import { notice } from './pi-normalize.js';
import { isRecord, recordsOf, textOf } from './record.js';

/** @typedef {import('./normalize.js').Output} Output */
/** @typedef {import('./pi-rpc.js').PiRecord} PiRecord */

// pi runs its own /compact only in its terminal UI, so pitwall turns it into the RPC command
const COMPACT_RE = /^\/compact(?:\s+(.*))?$/s;

/**
 * pi takes one text and a list of images per prompt, so the text blocks of a message are joined.
 * @param {unknown} content a string or a list of Messages API content blocks
 */
export function toPrompt(content) {
  const message = plainText(content, '\n\n');
  const images = blocksOf(content)
    .filter((block) => block.type === 'image' && isRecord(block.source))
    .map((block) => {
      const source = /** @type {PiRecord} */ (block.source);
      return { type: 'image', data: textOf(source.data), mimeType: textOf(source.media_type) };
    });
  return { message, ...(images.length > 0 && { images }) };
}

/**
 * @param {unknown} content a string or a list of Messages API content blocks
 * @returns {PiRecord | null} the compact command the message asks for, null for any other message
 */
export function compactCommand(content) {
  const { message, images } = toPrompt(content);
  const match = images ? null : COMPACT_RE.exec(message.trim());
  if (!match) {
    return null;
  }
  const instructions = (match[1] ?? '').trim();
  return { type: 'compact', ...(instructions !== '' && { customInstructions: instructions }) };
}

/**
 * The messages of one live session on their way to pi: pi queues what is sent during a run,
 * refuses a prompt while it compacts, and stamps the messages it saves with its own time.
 * @param {object} deps
 * @param {(command: PiRecord) => Promise<unknown>} deps.request
 * @param {(outputs: Output[]) => void} deps.emit
 * @param {(title: string, err: unknown) => void} deps.failed
 * @param {Map<string, number>} deps.sentAt the page asks for an image of a live message by the uuid pitwall gave it, which pi never sees, so each one is tied to the time pi stamps on the message it saves
 */
export function createPiPrompts({ request, emit, failed, sentAt }) {
  // Sends pi queued behind its run, oldest first, which an interrupt drops
  /** @type {string[]} */
  let queuedSends = [];
  let running = false;
  let promptsInFlight = 0;
  let compacting = false;
  // pi refuses a prompt while it compacts, so pitwall keeps them until it is done
  /** @type {{uuid: string, content: unknown}[]} */
  let heldWhileCompacting = [];
  // Sends with images that pi has not echoed yet, oldest first
  /** @type {{uuid: string, text: string, images: number}[]} */
  let unechoed = [];
  /** @type {string[]} */
  const tied = [];

  /** @param {string[]} uuids */
  function forgetSends(uuids) {
    unechoed = unechoed.filter((sent) => !uuids.includes(sent.uuid));
  }

  /**
   * pi may add hints after the text of a message whose images it resized, and an extension may
   * add messages of its own, so a send is found by its text and its number of images.
   * @param {PiRecord} message a user message pi accepted
   */
  function tieImages(message) {
    const blocks = recordsOf(message.content);
    const images = blocks.filter((block) => block.type === 'image').length;
    const text = blocks.find((block) => block.type === 'text')?.text;
    if (images === 0 || typeof text !== 'string' || typeof message.timestamp !== 'number') {
      return;
    }
    const index = unechoed.findIndex(
      (sent) =>
        sent.images === images && (text === sent.text || text.startsWith(`${sent.text}\n\n`)),
    );
    if (index !== -1) {
      const [sent] = unechoed.splice(index, 1);
      sentAt.set(sent.uuid, message.timestamp);
      tied.push(sent.uuid);
    }
  }

  /**
   * @param {string} uuid
   * @param {unknown} content
   */
  function sendPrompt(uuid, content) {
    const prompt = toPrompt(content);
    if (prompt.images) {
      unechoed.push({ uuid, text: prompt.message, images: prompt.images.length });
    }
    promptsInFlight += 1;
    request({ type: 'prompt', ...prompt, streamingBehavior: 'followUp' })
      .then(
        (data) => {
          const disposition = isRecord(data) ? data.disposition : null;
          if (disposition === 'queued') {
            queuedSends.push(uuid);
          } else if (disposition === 'handled') {
            forgetSends([uuid]);
            // A command an extension handled starts no run, so no settle will come
            if (!running) {
              emit([{ kind: 'state', state: 'idle' }]);
            }
          }
        },
        (err) => {
          forgetSends([uuid]);
          failed('prompt refused', err);
          emit([
            notice('error', `pi refused the message: ${errorMessage(err)}`),
            ...(running ? [] : [/** @type {Output} */ ({ kind: 'state', state: 'idle' })]),
          ]);
        },
      )
      .finally(() => {
        promptsInFlight -= 1;
      });
  }

  /**
   * pi aborts its run to compact, so a compaction asked for during a run is refused rather
   * than cutting the run short. A failed compaction is reported by its compaction_end.
   * @param {PiRecord} command
   */
  function compact(command) {
    if (running || promptsInFlight > 0) {
      emit([
        notice('warn', 'pi compacts only between runs: send /compact again once this run ends'),
      ]);
      return;
    }
    compacting = true;
    request(command)
      .catch((err) => failed('compact failed', err))
      .finally(() => {
        compacting = false;
        const held = heldWhileCompacting;
        heldWhileCompacting = [];
        if (held.length === 0) {
          emit([{ kind: 'state', state: 'idle' }]);
        }
        for (const { uuid, content } of held) {
          sendPrompt(uuid, content);
        }
      });
  }

  return {
    /**
     * Tracked on arrival, as the answers to prompts are, not when the session reads the record.
     * @param {PiRecord} record an event of the RPC stream
     */
    observe(record) {
      if (record.type === 'agent_start') {
        running = true;
      } else if (record.type === 'agent_settled') {
        running = false;
        queuedSends = [];
      } else if (
        record.type === 'message_end' &&
        isRecord(record.message) &&
        record.message.role === 'user'
      ) {
        tieImages(record.message);
      }
    },

    /**
     * @param {string} uuid
     * @param {unknown} content
     */
    deliver(uuid, content) {
      if (compacting) {
        heldWhileCompacting.push({ uuid, content });
        return;
      }
      const command = compactCommand(content);
      if (command) {
        compact(command);
      } else {
        sendPrompt(uuid, content);
      }
    },

    /**
     * pi runs what it queued once aborted, so the queue goes first.
     * @returns {Promise<string[]>} the uuids of the sends that were dropped
     */
    async interrupt() {
      /** @type {string[]} */
      let dropped = heldWhileCompacting.map(({ uuid }) => uuid);
      heldWhileCompacting = [];
      try {
        const cleared = /** @type {PiRecord} */ (await request({ type: 'clear_queue' }));
        const count =
          (Array.isArray(cleared.steering) ? cleared.steering.length : 0) +
          (Array.isArray(cleared.followUp) ? cleared.followUp.length : 0);
        dropped = [...dropped, ...(count === 0 ? [] : queuedSends.slice(-count))];
        queuedSends = [];
        forgetSends(dropped);
      } catch (err) {
        // The run is still stopped; what stays queued runs after it, as sent
        failed('clear_queue refused', err);
      }
      await request({ type: 'abort' });
      return dropped;
    },

    release() {
      for (const uuid of tied) {
        sentAt.delete(uuid);
      }
    },
  };
}
