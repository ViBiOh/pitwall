/** @typedef {{getItem: (key: string) => string|null, setItem: (key: string, value: string) => void, removeItem: (key: string) => void}} StorageLike */

/**
 * Storage that never throws: a full or disabled store falls back to memory for the rest of the page's life.
 * @param {StorageLike} storage
 */
export function createPreferences(storage) {
  /** @type {Map<string, string>} */
  const memory = new Map();
  /** @type {Set<string>} */
  const shadowed = new Set();

  return {
    /**
     * @param {string} key
     * @returns {string|null}
     */
    read(key) {
      if (shadowed.has(key)) {
        return memory.get(key) ?? null;
      }
      try {
        return storage.getItem(key);
      } catch {
        return memory.get(key) ?? null;
      }
    },
    /**
     * @param {string} key
     * @param {string} value
     */
    write(key, value) {
      memory.set(key, value);
      try {
        storage.setItem(key, value);
        shadowed.delete(key);
      } catch {
        shadowed.add(key);
      }
    },
    /** @param {string} key */
    remove(key) {
      memory.delete(key);
      shadowed.delete(key);
      try {
        storage.removeItem(key);
      } catch {
        // Nothing stored means nothing to remove.
      }
    },
  };
}

/**
 * Reading the storage global itself can throw (blocked cookies), so every access goes through the getter inside the guarded wrapper.
 * @param {() => StorageLike} getStorage
 */
export function createBrowserPreferences(getStorage) {
  return createPreferences({
    getItem: (key) => getStorage().getItem(key),
    setItem: (key, value) => getStorage().setItem(key, value),
    removeItem: (key) => getStorage().removeItem(key),
  });
}
