import { CODE_ALREADY_LIVE } from '../constants.js';
import { attachmentFields } from './attachment-types.js';
import { isApiError } from '../net/api.js';
import { attempt } from './attempt.js';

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
 * @param {Pick<ReturnType<typeof import('../net/api.js').createApi>, 'send'|'createSession'>} deps.api
 * @param {() => AppState} deps.getState
 * @param {(session: SessionSummary) => void} deps.adopt a session this client created
 * @param {(hash: string) => void} deps.navigate
 * @param {(harness: string) => void} deps.rememberHarness stores the harness new sessions start on
 * @param {(err: unknown) => void} deps.fail
 */
export function createSessionActions({ api, getState, adopt, navigate, rememberHarness, fail }) {
  /**
   * @param {string} cwd
   * @param {string|null} harness null leaves the choice to the server
   * @returns {Promise<SessionSummary>}
   */
  async function startIn(cwd, harness) {
    const { session } = await api.createSession({
      ...modeOf(getState()),
      ...(harness === null ? {} : { harness }),
      cwd,
    });
    adopt(session);
    return session;
  }

  return {
    /**
     * @param {string} text
     * @param {Attachment[]} attachments
     * @param {{shell?: boolean, target?: string}} [options] shell: text is a `!` command, without the `!`; target: the session id the message was written for, the screen's when absent
     * @returns {Promise<boolean>} whether the message went out
     */
    async send(text, attachments, { shell = false, target } = {}) {
      const state = getState();
      /** @type {import('./state.js').Route} */
      const route = target === undefined ? state.route : { view: 'session', id: target };
      try {
        if (route.view === 'session' && state.sessions.some((item) => item.id === route.id)) {
          await api.send(route.id, text, attachments, shell);
        } else if (route.view === 'session') {
          try {
            const resumed = await api.createSession({
              resume: route.id,
              ...modeOf(state),
              ...promptOf(text, attachments, shell),
            });
            adopt(resumed.session);
          } catch (err) {
            // Another tab resumed it first: the session is live, so the message goes to it.
            if (!isApiError(err, { code: CODE_ALREADY_LIVE })) {
              throw err;
            }
            await api.send(route.id, text, attachments, shell);
            navigate(`#/s/${route.id}`);
          }
        } else {
          return false;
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
     * @throws {unknown} what the server answered when it refused
     */
    async start(cwd) {
      await startIn(cwd, getState().draftHarness);
    },
    /**
     * A harness is picked before the first message: a new session starts in the same directory on
     * it, and opening that one leaves the other, which closes it and carries its text over.
     * @param {string} sessionId a session nothing was sent to
     * @param {string} harness
     * @returns {Promise<string|null>} the harness now in effect, null when the switch failed
     */
    async switchHarness(sessionId, harness) {
      const current = getState().sessions.find((session) => session.id === sessionId);
      if (current === undefined || current.started) {
        return current?.harness ?? null;
      }
      const session = await attempt(() => startIn(current.cwd, harness), fail, null);
      if (session === null) {
        return null;
      }
      rememberHarness(harness);
      return session.harness;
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
