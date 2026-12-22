import { MILLIS_PER_SECOND } from './constants.js';
import { DomainError } from './errors.js';

/**
 * @param {number} waitMs
 * @returns {number} whole seconds, rounded up, so a client that waits that long is not refused again
 */
export const retryAfterSeconds = (waitMs) => Math.ceil(waitMs / MILLIS_PER_SECOND);

/**
 * At most one claim per key in every `minMs`. With `maxEntries`, the oldest key is forgotten once
 * more are kept.
 * @param {{minMs: number, maxEntries?: number, now: () => number, message: string}} options
 */
export function createIntervalGate({ minMs, maxEntries = Infinity, now, message }) {
  /** @type {Map<string, number>} */
  const last = new Map();

  return {
    /**
     * @param {string} key
     * @throws {DomainError} rate_limited, when the key was claimed less than `minMs` ago
     */
    claim(key) {
      const wait = (last.get(key) ?? -Infinity) + minMs - now();
      if (wait > 0) {
        throw new DomainError('rate_limited', message, {
          retryAfterSeconds: retryAfterSeconds(wait),
        });
      }
      last.set(key, now());
      if (last.size > maxEntries) {
        last.delete(/** @type {string} */ (last.keys().next().value));
      }
    },
  };
}
