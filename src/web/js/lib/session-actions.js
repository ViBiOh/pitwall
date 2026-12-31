import { CODE_ALREADY_LIVE } from '../constants.js';
import { attachmentFields } from './attachment-types.js';
import { isApiError } from '../net/api.js';
import { attempt } from './attempt.js';
import { isLiveId, openSessionId } from './selectors.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').Attachment} Attachment */

/**
 * @param {AppState} state
 * @returns {{permissionMode?: import('../../../protocol.js').PermissionMode}} nothing before the server info arrives, so the server default applies
 */
function modeOf(state) {
  return state.draftMode === null ? {} : { permissionMode: state.draftMode };
}

/**
 * @param {string} text
 * @param {Attachment[]} attachments
 * @param {boolean} shell
 * @returns {Pick<import('../../../protocol.js').CreateSessionBody, 'prompt'|'images'|'files'|'shell'>}
 */
function promptOf(text, attachments, shell) {
  if (shell) {
    return { prompt: text, shell: true };
  }
  return { prompt: text, ...attachmentFields(attachments) };
}

/**
 * Starting a new session, sending to the screen's session, or resuming a past one.
 * @param {object} deps
 * @param {Pick<ReturnType<typeof import('../net/api.js').createApi>, 'send'|'sendNow'|'createSession'>} deps.api
 * @param {() => AppState} deps.getState
 * @param {(session: SessionSummary) => void} deps.adopt a session this client created
 * @param {(hash: string) => void} deps.navigate
 * @param {(err: unknown) => void} deps.fail
 */
export function createSessionActions({ api, getState, adopt, navigate, fail }) {
  /**
   * @param {string} sessionId a past session
   * @param {string} text
   * @param {Attachment[]} attachments
   * @param {boolean} shell
   */
  async function resumeAndSend(sessionId, text, attachments, shell) {
    try {
      const resumed = await api.createSession({
        resume: sessionId,
        ...modeOf(getState()),
        ...promptOf(text, attachments, shell),
      });
      adopt(resumed.session);
    } catch (err) {
      // Another tab resumed it first: the session is live, so the message goes to it.
      if (!isApiError(err, { code: CODE_ALREADY_LIVE })) {
        throw err;
      }
      await api.send(sessionId, text, attachments, shell);
      navigate(`#/s/${sessionId}`);
    }
  }

  return {
    /**
     * @param {string} text
     * @param {Attachment[]} attachments
     * @param {{shell?: boolean, now?: boolean, target?: string}} [options] shell: text is a `!` command, without the `!`; now: the running turn gives way to the message; target: the session id the message was written for, the screen's when absent
     * @returns {Promise<boolean>} whether the message went out
     */
    async send(text, attachments, { shell = false, now = false, target } = {}) {
      const state = getState();
      const sessionId = target ?? openSessionId(state);
      if (sessionId === null) {
        return false;
      }
      try {
        if (isLiveId(state, sessionId)) {
          const { uuid } = await api.send(sessionId, text, attachments, shell);
          if (now) {
            // The message is sent by then, so a refusal must not keep it in the box
            await attempt(() => api.sendNow(sessionId, uuid), fail, null);
          }
        } else {
          await resumeAndSend(sessionId, text, attachments, shell);
        }
        return true;
      } catch (err) {
        fail(err);
        return false;
      }
    },
    /**
     * Nothing is sent, so the model, effort and skills of the session can be read and set first.
     * @param {string} cwd
     * @param {string|null} harness null leaves the choice to the server
     * @throws {unknown} what the server answered when it refused
     */
    async start(cwd, harness) {
      const { session } = await api.createSession({
        ...modeOf(getState()),
        ...(harness === null ? {} : { harness }),
        cwd,
      });
      adopt(session);
    },
    /**
     * @param {string} sessionId
     * @returns {Promise<SessionSummary|null>} the live session, null when the server refused
     */
    async resume(sessionId) {
      const created = await attempt(
        () => api.createSession({ resume: sessionId, ...modeOf(getState()) }),
        fail,
        null,
      );
      if (created === null) {
        return null;
      }
      adopt(created.session);
      return created.session;
    },
  };
}
