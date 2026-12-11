import { CLEANUP_MAX_IDS, CLEANUP_MAX_SESSIONS } from './constants.js';
import { DomainError } from './errors.js';
import { removeLeftovers } from './leftovers.js';

/** @typedef {import('../protocol.js').PastSession} PastSession */
/** @typedef {import('../protocol.js').CleanupBody} CleanupBody */

/** @param {unknown} err */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/** @param {number} count */
const sessionsOf = (count) => `${count} ${count === 1 ? 'session' : 'sessions'}`;

/**
 * @param {object} deps
 * @param {import('./sdk.js').Agent} deps.agent
 * @param {ReturnType<typeof import('./history.js').createHistory>} deps.history
 * @param {() => Set<string>} deps.liveIds
 * @param {(sessionId: string) => () => void} deps.lock claims a past session for the duration of one change, or throws
 * @param {() => void} deps.onChange called after anything changed, so that clients reload
 * @param {import('./log.js').Logger} deps.log
 * @param {string} deps.projectsDir where Claude Code keeps its transcripts
 */
export function createCleanup({ agent, history, liveIds, lock, onChange, log, projectsDir }) {
  /**
   * A session that changed in the last minutes may be open in a terminal, where deleting or
   * archiving it would pull it out from under the user, so only an explicit force goes on.
   * @param {string} sessionId
   * @param {{force: boolean, action: 'archive' | 'unarchive' | 'delete'}} options
   */
  async function find(sessionId, { force, action }) {
    const session = await history.getPast(sessionId);
    if (!session) {
      throw new DomainError('not_found', 'No such session');
    }
    if (session.recentlyActive && !force && action !== 'unarchive') {
      throw new DomainError(
        'recently_active',
        'The session changed in the last 2 minutes and may be open in a terminal',
      );
    }
    return session;
  }

  /**
   * @param {string} sessionId
   * @param {'archive' | 'unarchive' | 'delete'} action
   * @param {boolean} force
   */
  async function change(sessionId, action, force) {
    const release = lock(sessionId);
    try {
      await perform(action, await find(sessionId, { force, action }));
    } finally {
      release();
    }
  }

  /** @param {PastSession} session */
  async function destroy(session) {
    const options = { dir: session.cwd };
    try {
      await agent.deleteSession(session.id, options);
    } catch (err) {
      if (await agent.getSessionInfo(session.id, options)) {
        throw err;
      }
      try {
        const removed = await removeLeftovers(projectsDir, session.id);
        log.warn(
          `deleted session ${session.id}, but Claude Code could not remove all of it (${messageOf(err)}); removed ${removed.length} leftover ${removed.length === 1 ? 'directory' : 'directories'}`,
        );
      } catch (leftoversErr) {
        log.warn(
          `deleted session ${session.id}, but Claude Code could not remove all of it (${messageOf(err)}) and the leftovers stay (${messageOf(leftoversErr)})`,
        );
      }
    }
  }

  /**
   * @param {'archive' | 'unarchive' | 'delete'} action
   * @param {PastSession} session
   */
  function perform(action, session) {
    const options = { dir: session.cwd };
    if (action === 'archive') {
      return agent.archiveSession(session.id, options);
    }
    if (action === 'unarchive') {
      return agent.unarchiveSession(session.id, options);
    }
    return destroy(session);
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
      const release = lock(sessionId);
      try {
        const session = await history.getPast(sessionId);
        if (!session) {
          throw new DomainError('not_found', 'No such session');
        }
        await agent.renameSession(sessionId, title, { dir: session.cwd });
      } finally {
        release();
      }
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
          const release = lock(session.id);
          try {
            // The listing may be minutes old, and the session may have been resumed since
            const current = await history.getPast(session.id);
            if (
              !current ||
              current.recentlyActive ||
              current.lastModified !== session.lastModified
            ) {
              log.warn(`history ${action} skipped ${session.id}: it changed since the listing`);
              continue;
            }
            await perform(action, session);
          } finally {
            release();
          }
          done.push(session);
        } catch (err) {
          log.warn(`history ${action} skipped ${session.id}: ${messageOf(err)}`);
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
