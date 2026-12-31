import { COMPACT_COMMAND, HTTP_NOT_FOUND } from '../constants.js';
import { explain, isApiError } from '../net/api.js';
import { attempt } from './attempt.js';
import { openSessionId } from './selectors.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('./state.js').Action} Action */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */

/**
 * Actions that are one call on a session and report a failure as a toast.
 * @param {object} deps
 * @param {Pick<ReturnType<typeof import('../net/api.js').createApi>, 'interrupt'|'sendNow'|'stopTask'|'setMode'|'setModel'|'setEffort'|'decide'|'send'|'close'|'fork'|'skills'|'image'>} deps.api
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 * @param {(hash: string) => void} deps.navigate
 * @param {(sessionId: string) => void|Promise<void>} deps.resume
 * @param {(mode: PermissionMode) => void} deps.rememberMode stores the mode new sessions start in
 * @param {(err: unknown) => void} deps.fail
 */
export function createApiActions({
  api,
  getState,
  dispatch,
  navigate,
  resume,
  rememberMode,
  fail,
}) {
  return {
    /** Interrupts the session on screen. */
    async interrupt() {
      const sessionId = openSessionId(getState());
      if (sessionId !== null) {
        await attempt(() => api.interrupt(sessionId), fail, null);
      }
    },
    /**
     * @param {string} sessionId
     * @param {string} uuid a message that waits behind the running turn
     * @returns {Promise<boolean>} whether the server took the request
     */
    sendNow: (sessionId, uuid) =>
      attempt(() => api.sendNow(sessionId, uuid).then(() => true), fail, false),
    /**
     * @param {string} sessionId
     * @param {string} taskId
     * @returns {Promise<boolean>} whether the task was stopped
     */
    stopTask: (sessionId, taskId) =>
      attempt(() => api.stopTask(sessionId, taskId).then(() => true), fail, false),
    /**
     * Only a pick made for the next session is remembered, changing a live session is just that
     * session's business.
     * @param {string} sessionId
     * @param {PermissionMode} mode
     * @returns {Promise<{permissionMode: PermissionMode}|null>} the mode now in effect, null when the change failed
     */
    setMode: (sessionId, mode) => attempt(() => api.setMode(sessionId, mode), fail, null),
    setDraftMode: rememberMode,
    /**
     * @param {string} sessionId
     * @param {string} model a model option value
     */
    setModel: (sessionId, model) => attempt(() => api.setModel(sessionId, model), fail, null),
    /**
     * @param {string} sessionId
     * @param {import('../../../protocol.js').EffortLevel} effort
     */
    setEffort: (sessionId, effort) => attempt(() => api.setEffort(sessionId, effort), fail, null),
    /**
     * A request the server no longer knows is settled, so it counts as decided.
     * @param {string} sessionId
     * @param {string} requestId
     * @param {import('../../../protocol.js').DecisionBody} body
     * @returns {Promise<boolean>}
     */
    async decide(sessionId, requestId, body) {
      try {
        await api.decide(sessionId, requestId, body);
        return true;
      } catch (err) {
        if (isApiError(err, { status: HTTP_NOT_FOUND })) {
          return true;
        }
        fail(err);
        return false;
      }
    },
    /** @param {string} sessionId */
    compact: (sessionId) => attempt(() => api.send(sessionId, COMPACT_COMMAND, []), fail, null),
    /** @param {string} sessionId */
    async closeSession(sessionId) {
      await attempt(
        async () => {
          await api.close(sessionId);
          if (openSessionId(getState()) === sessionId) {
            navigate('#/');
          }
        },
        fail,
        null,
      );
    },
    /**
     * @param {string} sessionId
     * @param {string} upToMessageId
     */
    async fork(sessionId, upToMessageId) {
      const forked = await attempt(() => api.fork(sessionId, upToMessageId), fail, null);
      if (forked !== null) {
        await resume(forked.sessionId);
      }
    },
    /**
     * @param {string} sessionId
     * @returns {Promise<import('./attempt.js').Answer<import('../../../protocol.js').SkillsResult['skills']>>}
     */
    async loadSkills(sessionId) {
      try {
        const { skills } = await api.skills(sessionId);
        dispatch({ type: 'skills/loaded', sessionId, skills });
        return { ok: true, value: skills };
      } catch (err) {
        return { ok: false, message: explain(err) };
      }
    },
    /**
     * @param {string} sessionId
     * @param {string} uuid
     * @param {number} index
     * @returns {Promise<import('./attempt.js').Answer<Blob>>}
     */
    async loadImage(sessionId, uuid, index) {
      try {
        return { ok: true, value: await api.image(sessionId, uuid, index) };
      } catch (err) {
        const message = isApiError(err, { status: HTTP_NOT_FOUND })
          ? 'This image is no longer in the transcript.'
          : explain(err);
        return { ok: false, message };
      }
    },
  };
}
