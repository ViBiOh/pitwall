import { realpath, stat } from 'node:fs/promises';
import { isInside } from './paths.js';

/** @param {string} root real path of an existing directory */
export function createProjectRoot(root) {
  /**
   * @param {string} path
   * @returns {Promise<string | null>} the real path of an existing directory inside the root
   */
  async function resolve(path) {
    try {
      const real = await realpath(path);
      return isInside(root, real) && (await stat(real)).isDirectory() ? real : null;
    } catch {
      return null;
    }
  }

  return {
    path: root,
    resolve,

    /** @returns {typeof resolve} a resolver that checks each path once, for listings with many rows */
    resolver() {
      /** @type {Map<string, Promise<string | null>>} */
      const seen = new Map();
      return (path) => {
        let found = seen.get(path);
        if (!found) {
          found = resolve(path);
          seen.set(path, found);
        }
        return found;
      };
    },
  };
}
