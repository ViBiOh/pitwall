/**
 * @template {unknown[]} Args
 * @typedef {object} Listeners
 * @property {(listener: (...args: Args) => void) => () => void} add  returns the unsubscribe function
 * @property {(...args: Args) => void} emit
 * @property {() => void} clear
 * @property {number} size
 */

/**
 * The set is iterated live, so a listener that unsubscribes another during an emit keeps it from
 * being called. A listener that throws stops the emit.
 * @template {unknown[]} Args
 * @returns {Listeners<Args>}
 */
export function createListeners() {
  /** @type {Set<(...args: Args) => void>} */
  const set = new Set();
  return {
    add(listener) {
      set.add(listener);
      return () => set.delete(listener);
    },
    emit(...args) {
      for (const listener of set) {
        listener(...args);
      }
    },
    clear: () => set.clear(),
    get size() {
      return set.size;
    },
  };
}
