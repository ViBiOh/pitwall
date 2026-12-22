/**
 * @template Handle
 * @typedef {object} Timers
 * @property {(callback: () => void, millis: number) => Handle} setTimeout
 * @property {(handle: Handle) => void} clearTimeout
 */

/**
 * @template Handle
 * @typedef {Timers<Handle> & {random: () => number}} RandomTimers random is in [0, 1)
 */

/**
 * One pending callback at a time: starting again replaces the one that waits.
 * @template Handle
 * @param {Timers<Handle>} timers
 */
export function createTimer(timers) {
  /** @type {Handle|null} */
  let handle = null;

  function cancel() {
    if (handle !== null) {
      timers.clearTimeout(handle);
      handle = null;
    }
  }

  return {
    cancel,
    /**
     * @param {() => void} callback
     * @param {number} millis
     */
    start(callback, millis) {
      cancel();
      handle = timers.setTimeout(() => {
        handle = null;
        callback();
      }, millis);
    },
  };
}
