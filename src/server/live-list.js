import { join } from 'node:path';
import { writePrivateFileAtomic } from './atomic-file.js';
import { MAX_SESSIONS, MODEL_TEXT_MAX_CHARS, PERMISSION_MODES, UUID_RE } from './constants.js';
import { readSmallFile } from './small-file.js';

/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */
/** @typedef {{id: string, permissionMode: PermissionMode, model: string | null, costUsd: number | null}} LiveEntry  id is the transcript to resume */

export const LIVE_LIST_FILE = 'live-sessions.json';

/**
 * A list saved before costs were kept has no costUsd, which reads as nothing spent.
 * @param {unknown} value
 * @returns {value is Omit<LiveEntry, 'costUsd'> & {costUsd?: number | null}}
 */
function isEntry(value) {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { id, permissionMode, model, costUsd } = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof id === 'string' &&
    UUID_RE.test(id) &&
    PERMISSION_MODES.includes(/** @type {PermissionMode} */ (permissionMode)) &&
    (model === null ||
      (typeof model === 'string' && model !== '' && model.length <= MODEL_TEXT_MAX_CHARS)) &&
    (costUsd === undefined ||
      costUsd === null ||
      (typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd >= 0))
  );
}

/**
 * The sessions to resume on the next start. Saves wait for `release`, so a restore in progress
 * never writes a shorter list over the one it reads.
 * @param {object} deps
 * @param {string} deps.stateDir
 * @param {import('./log.js').Logger} deps.log
 */
export function createLiveList({ stateDir, log }) {
  const file = join(stateDir, LIVE_LIST_FILE);
  let held = true;
  /** @type {LiveEntry[] | null} */
  let pending = null;
  let written = '';
  let writes = Promise.resolve();

  /** @param {LiveEntry[]} entries */
  function write(entries) {
    const content = JSON.stringify(entries);
    if (content === written) {
      return;
    }
    written = content;
    writes = writes
      .then(() => writePrivateFileAtomic(file, `${content}\n`))
      .catch((err) => {
        written = '';
        log.warn(`live session list not saved: ${err instanceof Error ? err.message : err}`);
      });
  }

  return {
    /** @returns {Promise<LiveEntry[]>} */
    async load() {
      const content = await readSmallFile(file, log);
      if (content === null) {
        return [];
      }
      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch {
        log.warn(`ignoring ${file}: not JSON`);
        return [];
      }
      if (!Array.isArray(parsed)) {
        log.warn(`ignoring ${file}: not a list`);
        return [];
      }
      written = JSON.stringify(parsed);
      const entries = parsed
        .filter(isEntry)
        .map((entry) => ({ ...entry, costUsd: entry.costUsd ?? null }));
      if (entries.length < parsed.length) {
        log.warn(`ignoring ${parsed.length - entries.length} unusable entries of ${file}`);
      }
      return entries.slice(0, MAX_SESSIONS);
    },

    /** @param {LiveEntry[]} entries */
    save(entries) {
      if (held) {
        pending = entries;
        return;
      }
      write(entries);
    },

    release() {
      held = false;
      write(pending ?? []);
      pending = null;
    },

    flush: () => writes,
  };
}
