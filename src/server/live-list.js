import { writePrivateFileAtomic } from './atomic-file.js';
import {
  CLAUDE_HARNESS,
  HARNESS_ID_RE,
  MAX_SESSIONS,
  UUID_RE,
  asEffort,
  asPermissionMode,
} from './constants.js';
import { readSmallFile } from './small-file.js';
import { statePaths } from './state-paths.js';
import { isModelText } from './text.js';
import { errorMessage } from './errors.js';

/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../protocol.js').EffortLevel} EffortLevel */
/**
 * id is the transcript to resume. cwd and title restore a session of a harness without history,
 * whose transcript the server does not read.
 * @typedef {{id: string, harness: string, cwd: string | null, title: string | null, permissionMode: PermissionMode, model: string | null, effort: EffortLevel | null, costUsd: number | null}} LiveEntry
 */
/** @typedef {'harness' | 'cwd' | 'title' | 'costUsd' | 'effort'} OptionalField */

/** @param {unknown} value */
const isOptionalText = (value) =>
  value === undefined || value === null || typeof value === 'string';

/**
 * An entry without a harness ran on Claude Code; one without a cost or an effort reads as nothing
 * spent and the server's default effort.
 * @param {unknown} value
 * @returns {value is Omit<LiveEntry, OptionalField> & Partial<Pick<LiveEntry, OptionalField>>}
 */
function isEntry(value) {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { id, harness, cwd, title, permissionMode, model, effort, costUsd } =
    /** @type {Record<string, unknown>} */ (value);
  return (
    typeof id === 'string' &&
    UUID_RE.test(id) &&
    (harness === undefined || (typeof harness === 'string' && HARNESS_ID_RE.test(harness))) &&
    isOptionalText(cwd) &&
    isOptionalText(title) &&
    asPermissionMode(permissionMode) !== undefined &&
    (model === null || isModelText(model)) &&
    (effort === undefined || effort === null || asEffort(effort) !== undefined) &&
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
  const file = statePaths(stateDir).liveList;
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
        log.warn(`live session list not saved: ${errorMessage(err)}`);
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
      const entries = parsed.filter(isEntry).map((entry) => ({
        ...entry,
        harness: entry.harness ?? CLAUDE_HARNESS,
        cwd: entry.cwd ?? null,
        title: entry.title ?? null,
        effort: entry.effort ?? null,
        costUsd: entry.costUsd ?? null,
      }));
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
