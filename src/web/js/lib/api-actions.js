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
 * @param {Pick<ReturnType<typeof import('../net/api.js').createApi>, 'interrupt'|'stopTask'|'setModel'|'setEffort'|'decide'|'send'|'close'|'fork'|'skills'|'image'>} deps.api
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 * @param {(hash: string) => void} deps.navigate
 * @param {(sessionId: string) => void|Promise<void>} deps.resume
 * @param {(err: unknown) => void} deps.fail
 */
export function createApiActions({ api, getState, dispatch, navigate, resume, fail }) {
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
     * @param {string} taskId
     * @returns {Promise<boolean>} whether the task was stopped
     */
    stopTask: (sessionId, taskId) =>
      attempt(() => api.stopTask(sessionId, taskId).then(() => true), fail, false),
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
     * @returns {Promise<import('../../../protocol.js').SkillsResult['skills']|string>} the failure message when the call failed
     */
    async loadSkills(sessionId) {
      try {
        const { skills } = await api.skills(sessionId);
        dispatch({ type: 'skills/loaded', sessionId, skills });
        return skills;
      } catch (err) {
        return explain(err);
      }
    },
    /**
     * @param {string} sessionId
     * @param {string} uuid
     * @param {number} index
     * @returns {Promise<Blob|string>} the failure message when the image could not be read
     */
    async loadImage(sessionId, uuid, index) {
      try {
        return await api.image(sessionId, uuid, index);
      } catch (err) {
        return isApiError(err, { status: HTTP_NOT_FOUND })
          ? 'This image is no longer in the transcript.'
          : explain(err);
      }
    },
  };
}
