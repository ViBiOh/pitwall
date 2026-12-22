import { LOGIN_FAILURE_WINDOW_MS, LOGIN_MAX_FAILURES } from './constants.js';
import { retryAfterSeconds } from './interval-gate.js';

/**
 * Every client reaches the server through the same forwarded port, so failures are counted for
 * all of them together rather than per address.
 * @param {{now: () => number}} options
 */
export function createLoginThrottle({ now }) {
  let failures = 0;
  let windowStart = 0;

  function reset() {
    if (now() - windowStart >= LOGIN_FAILURE_WINDOW_MS) {
      failures = 0;
    }
  }

  return {
    /** @returns {number} seconds to wait, 0 when an attempt may go on */
    retryAfter() {
      reset();
      if (failures < LOGIN_MAX_FAILURES) {
        return 0;
      }
      return retryAfterSeconds(windowStart + LOGIN_FAILURE_WINDOW_MS - now());
    },

    fail() {
      reset();
      if (failures === 0) {
        windowStart = now();
      }
      failures += 1;
    },
  };
}
