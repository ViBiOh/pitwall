import { CODE_RECENTLY_ACTIVE, HTTP_NOT_FOUND } from '../constants.js';
import { explain, isApiError } from '../net/api.js';
import { attempt } from './attempt.js';
import { resultText } from './cleanup.js';
import { cleanupCap } from './selectors.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */
/** @typedef {import('../../../protocol.js').CleanupBody} CleanupBody */

/**
 * Archive, restore, delete, clean up and rename. Each one reloads the past list when it is done,
 * and what a dialog shows is answered to it instead of toasted.
 * @param {object} deps
 * @param {Pick<ReturnType<typeof import('../net/api.js').createApi>, 'archiveSession'|'close'|'deleteSession'|'cleanup'|'renameSession'>} deps.api
 * @param {() => AppState} deps.getState
 * @param {(text: string, options?: {forceId?: string, undoId?: string}) => void} deps.toast
 * @param {(err: unknown) => void} deps.fail
 * @param {() => void} deps.reloadPast
 * @param {() => void} deps.refreshInfo
 * @param {() => string} deps.recentlyActiveText
 * @param {(sessionIds: string[]) => void} deps.forgetSessions
 * @param {() => void} deps.closeDialog
 * @param {() => void} deps.endRename
 */
export function createPastActions({
  api,
  getState,
  toast,
  fail,
  reloadPast,
  refreshInfo,
  forgetSessions,
  recentlyActiveText,
  closeDialog,
  endRename,
}) {
  /**
   * @param {PastSession} item
   * @param {boolean} archived false restores it
   * @param {boolean} [force] archives a session that was active a moment ago
   */
  async function archiveSession(item, archived, force = false) {
    try {
      await api.archiveSession(item.id, archived, force);
    } catch (err) {
      if (isApiError(err, { code: CODE_RECENTLY_ACTIVE })) {
        toast(recentlyActiveText(), { forceId: item.id });
      } else {
        fail(err);
      }
      reloadPast();
      return;
    }
    reloadPast();
    if (archived) {
      toast('Session archived', { undoId: item.id });
    } else {
      toast('Session restored');
    }
  }

  return {
    archiveSession,
    /** @param {string} sessionId */
    async forceArchive(sessionId) {
      const item = getState().past.items.find((candidate) => candidate.id === sessionId);
      if (item !== undefined) {
        await archiveSession(item, true, true);
      }
    },
    /** @param {string} sessionId */
    async undoArchive(sessionId) {
      const restored = await attempt(
        () => api.archiveSession(sessionId, false).then(() => true),
        fail,
        false,
      );
      if (restored) {
        toast('Session restored');
      }
      reloadPast();
    },
    /**
     * @param {string} sessionId
     * @param {boolean} force deletes a session that was active a moment ago
     * @returns {Promise<{recent: boolean, message: string}|null>} what the dialog shows, null once deleted
     */
    async deleteSession(sessionId, force) {
      const live = getState().sessions.some((session) => session.id === sessionId);
      if (live) {
        try {
          await api.close(sessionId);
        } catch (err) {
          return { recent: false, message: explain(err) };
        }
      }
      try {
        // A session closed a moment ago always reads as recently active
        await api.deleteSession(sessionId, force || live);
      } catch (err) {
        if (isApiError(err, { code: CODE_RECENTLY_ACTIVE })) {
          return { recent: true, message: recentlyActiveText() };
        }
        if (!isApiError(err, { status: HTTP_NOT_FOUND })) {
          return { recent: false, message: explain(err) };
        }
      }
      closeDialog();
      forgetSessions([sessionId]);
      reloadPast();
      refreshInfo();
      toast('Session deleted');
      return null;
    },
    /**
     * @param {CleanupBody} body
     * @returns {Promise<{count: number}|{error: string}>}
     */
    async previewCleanup(body) {
      try {
        const { count } = await api.cleanup(body);
        return { count };
      } catch (err) {
        return { error: explain(err) };
      }
    },
    /**
     * @param {CleanupBody} body
     * @returns {Promise<string|null>} the failure message, null once done
     */
    async runCleanup(body) {
      let result;
      try {
        result = await api.cleanup(body);
      } catch (err) {
        return explain(err);
      }
      closeDialog();
      if (body.action === 'delete') {
        forgetSessions(result.ids);
      }
      reloadPast();
      refreshInfo();
      toast(resultText(body.action, result.count, cleanupCap(getState())));
      return null;
    },
    /**
     * @param {string} sessionId
     * @param {string} title
     * @returns {Promise<string|null>} the failure message, null once saved
     */
    async renameSession(sessionId, title) {
      try {
        await api.renameSession(sessionId, title);
      } catch (err) {
        return explain(err);
      }
      endRename();
      if (!getState().sessions.some((session) => session.id === sessionId)) {
        reloadPast();
      }
      return null;
    },
  };
}
