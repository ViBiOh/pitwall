import { validateAttachments } from './attachment-types.js';

/** @typedef {import('./attachment-types.js').FileLike} FileLike */
/** @typedef {import('./attachment-types.js').AttachmentLimits} AttachmentLimits */
/**
 * @template {FileLike} T
 * @typedef {{key: string, file: T}} Pending
 */
/**
 * @template {FileLike} T
 * @typedef {Pending<T> & {url: string}} Attachment
 */

/**
 * Pending images and files per draft. A draft that is not on screen holds no object URL: `release` revokes them and
 * `list` creates them again, so a URL is live only while its thumbnail can be seen.
 * @template {FileLike} T
 * @param {{createUrl: (file: T) => string, revokeUrl: (url: string) => void}} deps
 */
export function createAttachments({ createUrl, revokeUrl }) {
  /** @type {Map<string, Pending<T>[]>} */
  const pending = new Map();
  /** @type {Map<string, Attachment<T>[]>} */
  const shown = new Map();
  /** @type {Attachment<T>[]} */
  const none = [];
  let counter = 0;

  /**
   * @template V
   * @param {Map<string, V[]>} map
   * @param {string} draft
   * @param {V[]} items
   */
  function store(map, draft, items) {
    if (items.length === 0) {
      map.delete(draft);
    } else {
      map.set(draft, items);
    }
  }

  /** @param {Pending<T>} item */
  function show(item) {
    return { ...item, url: createUrl(item.file) };
  }

  /** @param {string} draft */
  function release(draft) {
    for (const item of shown.get(draft) ?? []) {
      revokeUrl(item.url);
    }
    shown.delete(draft);
  }

  return {
    /**
     * @param {string} draft
     * @returns {Attachment<T>[]} the same array until the draft changes or is released
     */
    list(draft) {
      const known = shown.get(draft);
      if (known !== undefined) {
        return known;
      }
      const files = pending.get(draft) ?? [];
      if (files.length === 0) {
        return none;
      }
      const created = files.map(show);
      shown.set(draft, created);
      return created;
    },
    /**
     * @param {string} draft
     * @param {T[]} files
     * @param {AttachmentLimits} limits
     * @returns {{added: number, problem: string|null}}
     */
    add(draft, files, limits) {
      const current = pending.get(draft) ?? [];
      const { accepted, problem } = validateAttachments(
        current.map((item) => item.file),
        files,
        limits,
      );
      if (accepted.length > 0) {
        const added = accepted.map((file) => ({ key: `attachment-${++counter}`, file }));
        store(pending, draft, [...current, ...added]);
        const visible = shown.get(draft);
        if (visible !== undefined) {
          shown.set(draft, [...visible, ...added.map(show)]);
        }
      }
      return { added: accepted.length, problem };
    },
    /**
     * @param {string} draft
     * @param {string[]} keys
     */
    remove(draft, keys) {
      const leaving = (/** @type {{key: string}} */ item) => keys.includes(item.key);
      const staying = (/** @type {{key: string}} */ item) => !leaving(item);
      const visible = shown.get(draft) ?? [];
      if (visible.some(leaving)) {
        for (const item of visible.filter(leaving)) {
          revokeUrl(item.url);
        }
        store(shown, draft, visible.filter(staying));
      }
      const files = pending.get(draft) ?? [];
      if (files.some(leaving)) {
        store(pending, draft, files.filter(staying));
      }
    },
    release,
    /** @param {string} draft */
    clear(draft) {
      release(draft);
      pending.delete(draft);
    },
  };
}
