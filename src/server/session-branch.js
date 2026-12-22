import { createLatestGate } from './latest.js';

/**
 * The git branch of the session directory.
 * @param {object} deps
 * @param {string} deps.cwd
 * @param {(cwd: string) => Promise<string | null>} deps.read
 * @param {() => boolean} deps.closing
 * @param {() => void} deps.onChange
 */
export function createSessionBranch({ cwd, read, closing, onChange }) {
  const begin = createLatestGate();
  /** @type {string | null} */
  let current = null;

  return {
    get current() {
      return current;
    },

    // A turn may switch branches; only the newest read lands
    async refresh() {
      const isNewest = begin();
      const branch = await read(cwd);
      if (!isNewest() || closing() || branch === current) {
        return;
      }
      current = branch;
      onChange();
    },
  };
}
