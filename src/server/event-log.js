import { randomBytes } from 'node:crypto';
import { MAX_STRING, RANDOM_ID_BYTES, TRUNCATION_RESERVE } from './constants.js';

/** @typedef {import('../protocol.js').SessionEvent} SessionEvent */
/** @typedef {{type: string, ts?: number, [key: string]: unknown}} EventInput */

// Evicted slots are dropped from the array once there are this many and they are half of it
const COMPACT_AFTER = 1_024;

/**
 * @param {unknown} value
 * @param {number} [limit]
 * @returns {{value: any, truncated: boolean}}
 */
export function clampStrings(value, limit = MAX_STRING) {
  let truncated = false;
  const keep = limit - TRUNCATION_RESERVE;

  /**
   * @param {unknown} node
   * @returns {any}
   */
  function walk(node) {
    if (typeof node === 'string') {
      if (node.length <= limit) {
        return node;
      }
      truncated = true;
      return `${node.slice(0, keep)}\n… [truncated ${node.length - keep} characters]`;
    }
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child)]));
    }
    return node;
  }

  return { value: walk(value), truncated };
}

export class EventLog {
  /** @type {({event: SessionEvent, size: number} | undefined)[]} */
  #entries = [];
  // Entries before it are evicted; removing at the front would move the whole array each time
  #head = 0;
  #bytes = 0;
  // Streamed text counts against the byte budget only: one long answer must not push the history out
  #counted = 0;
  /** @type {Map<string, number>} open blocks and how many deltas each has in the log */
  #deltas = new Map();
  /** @type {Set<string>} */
  #openRequests = new Set();
  /** @type {Set<(event: SessionEvent) => void>} */
  #subscribers = new Set();
  #maxEvents;
  #maxBytes;
  #now;

  /** @param {{maxEvents: number, maxBytes: number, now?: () => number}} options */
  constructor({ maxEvents, maxBytes, now = Date.now }) {
    this.#maxEvents = maxEvents;
    this.#maxBytes = maxBytes;
    this.#now = now;
    this.logId = randomBytes(RANDOM_ID_BYTES).toString('hex');
    this.lastSeq = 0;
    this.evictedThrough = 0;
  }

  /**
   * @param {EventInput} partial
   * @returns {SessionEvent}
   */
  append(partial) {
    const { value, truncated } = clampStrings(partial);
    const event = {
      ...value,
      seq: ++this.lastSeq,
      ts: value.ts ?? this.#now(),
      ...(truncated && { truncated: true }),
    };
    const size = Buffer.byteLength(JSON.stringify(event));
    this.#entries.push({ event, size });
    this.#bytes += size;
    if (event.type === 'text_delta') {
      this.#deltas.set(event.blockId, (this.#deltas.get(event.blockId) ?? 0) + 1);
    } else {
      this.#counted += 1;
    }
    if (event.type === 'text') {
      this.#dropDeltas((blockId) => blockId === event.blockId);
    } else if (event.type === 'turn_end') {
      this.#dropDeltas(() => true);
    } else if (event.type === 'permission_request') {
      this.#openRequests.add(event.requestId);
    } else if (event.type === 'permission_resolved') {
      this.#openRequests.delete(event.requestId);
    }
    this.#evict();
    for (const notify of this.#subscribers) {
      notify(event);
    }
    return event;
  }

  /** @param {number} seq */
  since(seq) {
    return this.all().filter((event) => event.seq > seq);
  }

  all() {
    return this.#entries
      .slice(this.#head)
      .map((entry) => /** @type {{event: SessionEvent}} */ (entry).event);
  }

  /** @param {(event: SessionEvent) => void} listener */
  subscribe(listener) {
    this.#subscribers.add(listener);
    return () => this.#subscribers.delete(listener);
  }

  /** @returns {boolean} */
  #overLimit() {
    return this.#counted > this.#maxEvents || this.#bytes > this.#maxBytes;
  }

  /** A pending approval must stay replayable: a client that never saw it could not answer it. */
  #evict() {
    let index = this.#head;
    while (index < this.#entries.length && this.#overLimit()) {
      const { event, size } = /** @type {{event: SessionEvent, size: number}} */ (
        this.#entries[index]
      );
      if (event.type === 'permission_request' && this.#openRequests.has(event.requestId)) {
        index += 1;
        continue;
      }
      if (index === this.#head) {
        this.#entries[index] = undefined;
        this.#head += 1;
        index += 1;
      } else {
        this.#entries.splice(index, 1);
      }
      this.#forget(event, size);
      this.evictedThrough = Math.max(this.evictedThrough, event.seq);
    }
    if (this.#head > this.#entries.length / 2 && this.#head >= COMPACT_AFTER) {
      this.#entries = this.#entries.slice(this.#head);
      this.#head = 0;
    }
  }

  /**
   * @param {SessionEvent} event
   * @param {number} size
   */
  #forget(event, size) {
    this.#bytes -= size;
    if (event.type !== 'text_delta') {
      this.#counted -= 1;
      return;
    }
    const left = (this.#deltas.get(event.blockId) ?? 1) - 1;
    if (left > 0) {
      this.#deltas.set(event.blockId, left);
    } else {
      this.#deltas.delete(event.blockId);
    }
  }

  /**
   * A block is over once its final text arrives, and a block whose turn ended never will.
   * @param {(blockId: string) => boolean} isDropped
   */
  #dropDeltas(isDropped) {
    const dropped = [...this.#deltas.keys()].filter(isDropped);
    if (dropped.length === 0) {
      return;
    }
    const kept = [];
    for (const entry of this.#entries.slice(this.#head)) {
      const { event, size } = /** @type {{event: SessionEvent, size: number}} */ (entry);
      if (event.type === 'text_delta' && dropped.includes(event.blockId)) {
        this.#bytes -= size;
      } else {
        kept.push(entry);
      }
    }
    for (const blockId of dropped) {
      this.#deltas.delete(blockId);
    }
    this.#entries = kept;
    this.#head = 0;
  }
}
