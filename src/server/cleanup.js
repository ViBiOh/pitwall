import {
  CLEANUP_MAX_IDS,
  CLEANUP_MAX_SESSIONS,
  MILLIS_PER_MINUTE,
  RECENT_MS,
} from './constants.js';
import { DomainError, errorMessage } from './errors.js';

/** @typedef {import('../protocol.js').PastSession} PastSession */
/** @typedef {import('../protocol.js').CleanupBody} CleanupBody */

/** @param {number} count */
const sessionsOf = (count) => `${count} ${count === 1 ? 'session' : 'sessions'}`;

/**
 * @param {object} deps
 * @param {ReturnType<typeof import('./history.js').createHistory>} deps.history
 * @param {() => Set<string>} deps.liveIds
 * @param {(sessionId: string) => () => void} deps.lock claims a past session for the duration of one change, or throws
 * @param {() => void} deps.onChange called after anything changed, so that clients reload
 * @param {import('./log.js').Logger} deps.log
 */
export function createCleanup({ history, liveIds, lock, onChange, log }) {
  /**
   * @template T
   * @param {string} sessionId
   * @param {() => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function withLock(sessionId, work) {
    const release = lock(sessionId);
    try {
      return await work();
    } finally {
      release();
    }
  }

  /**
   * A session that changed in the last minutes may be open in a terminal, where deleting or
   * archiving it would pull it out from under the user, so only an explicit force goes on.
   * @param {string} sessionId
   * @param {{force: boolean, action: 'archive' | 'unarchive' | 'delete'}} options
   */
  async function find(sessionId, { force, action }) {
    const session = await history.requirePast(sessionId);
    if (session.recentlyActive && !force && action !== 'unarchive') {
      throw new DomainError(
        'recently_active',
        `The session changed in the last ${RECENT_MS / MILLIS_PER_MINUTE} minutes and may be open in a terminal`,
      );
    }
    return session;
  }

  /**
   * @param {string} sessionId
   * @param {'archive' | 'unarchive' | 'delete'} action
   * @param {boolean} force
   */
  function change(sessionId, action, force) {
    return withLock(sessionId, async () =>
      perform(action, await find(sessionId, { force, action })),
    );
  }

  /**
   * @param {'archive' | 'unarchive' | 'delete'} action
   * @param {PastSession} session
   */
  function perform(action, session) {
    return action === 'delete'
      ? history.remove(session)
      : history.archive(session, action === 'archive');
  }

  /**
   * @param {'archive' | 'unarchive' | 'delete'} action
   * @param {number} count
   * @param {string} [note]
   */
  function report(action, count, note = '') {
    log.info(`history ${action}: ${sessionsOf(count)}${note}`);
  }

  return {
    /**
     * @param {string} sessionId
     * @param {boolean} archived false unarchives
     * @param {{force?: boolean}} [options]
     */
    async archive(sessionId, archived, { force = false } = {}) {
      const action = archived ? 'archive' : 'unarchive';
      await change(sessionId, action, force);
      report(action, 1);
      onChange();
    },

    /**
     * A rename never pulls a session away from a terminal, so a recent change does not block it.
     * @param {string} sessionId
     * @param {string} title
     */
    async rename(sessionId, title) {
      await withLock(sessionId, async () =>
        history.rename(await history.requirePast(sessionId), title),
      );
      log.info(`history rename: ${sessionsOf(1)}`);
      onChange();
    },

    /**
     * @param {string} sessionId
     * @param {{force?: boolean}} [options]
     */
    async remove(sessionId, { force = false } = {}) {
      await change(sessionId, 'delete', force);
      report('delete', 1);
      onChange();
    },

    /**
     * A session that fails, or that changed since the listing, is skipped with a warning and not counted, so one bad transcript never stops the rest.
     * @param {CleanupBody} body
     * @returns {Promise<import('../protocol.js').CleanupResult>}
     */
    async run({ action, cwd, olderThanDays, includeArchived = false, dryRun = false }) {
      const found = await history.listOlderThan({
        cwd,
        olderThanDays,
        archived: action === 'delete' && includeArchived ? 'include' : 'exclude',
        exclude: liveIds(),
        limit: CLEANUP_MAX_SESSIONS,
      });
      /** @type {PastSession[]} */
      const done = [];
      for (const session of dryRun ? [] : found) {
        try {
          const performed = await withLock(session.id, async () => {
            // The listing may be minutes old, and the session may have been resumed since
            const current = await history.getPast(session.id);
            if (
              !current ||
              current.recentlyActive ||
              current.lastModified !== session.lastModified
            ) {
              return false;
            }
            await perform(action, session);
            return true;
          });
          if (!performed) {
            log.warn(`history ${action} skipped ${session.id}: it changed since the listing`);
            continue;
          }
          done.push(session);
        } catch (err) {
          log.warn(`history ${action} skipped ${session.id}: ${errorMessage(err)}`);
        }
      }
      const affected = dryRun ? found : done;
      report(action, affected.length, dryRun ? ' (dry run)' : '');
      if (!dryRun && done.length > 0) {
        onChange();
      }
      return {
        count: affected.length,
        ids: affected.slice(0, CLEANUP_MAX_IDS).map((session) => session.id),
      };
    },
  };
}
