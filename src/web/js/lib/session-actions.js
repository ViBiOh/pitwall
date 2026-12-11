import { attachmentFields } from './attachment-types.js';
import { newSessionCwd } from './selectors.js';
import { ApiError } from '../net/api.js';

/** @typedef {import('./store.js').AppState} AppState */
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
 * @param {AppState} state
 * @returns {{model?: string, effort?: import('../../../protocol.js').EffortLevel}} nothing picked leaves the defaults
 */
function picksOf(state) {
  return {
    ...(state.draftModel !== null && { model: state.draftModel }),
    ...(state.draftEffort !== null && { effort: state.draftEffort }),
  };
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
 * @param {string} target `new` for the draft, a session id otherwise
 * @returns {{view: 'draft'}|{view: 'session', id: string}}
 */
function routeOf(target) {
  return target === 'new' ? { view: 'draft' } : { view: 'session', id: target };
}

/**
 * Sending to the screen's session, starting a new one, or resuming a past one, whichever it is.
 * @param {object} deps
 * @param {Pick<ReturnType<typeof import('../net/api.js').createApi>, 'send'|'createSession'>} deps.api
 * @param {() => AppState} deps.getState
 * @param {(session: SessionSummary) => void} deps.adopt a session this client created
 * @param {(hash: string) => void} deps.navigate
 * @param {(err: unknown) => void} deps.fail
 */
export function createSessionActions({ api, getState, adopt, navigate, fail }) {
  return {
    /**
     * @param {string} text
     * @param {Attachment[]} attachments
     * @param {{shell?: boolean, target?: string}} [options] shell: text is a `!` command, without the `!`; target: `new` or the session id the message was written for, the screen's when absent
     * @returns {Promise<boolean>} whether the message went out
     */
    async send(text, attachments, { shell = false, target } = {}) {
      const state = getState();
      const route = target === undefined ? state.route : routeOf(target);
      try {
        if (route.view === 'session' && state.sessions.some((item) => item.id === route.id)) {
          await api.send(route.id, text, attachments, shell);
        } else if (route.view === 'draft') {
          const created = await api.createSession({
            ...modeOf(state),
            ...picksOf(state),
            cwd: newSessionCwd(state),
            ...promptOf(text, attachments, shell),
          });
          adopt(created.session);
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
            if (!(err instanceof ApiError && err.code === 'already_live')) {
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
     * @param {string} sessionId
     * @returns {Promise<SessionSummary|null>} the live session, null when the server refused
     */
    async resume(sessionId) {
      try {
        const { session } = await api.createSession({
          resume: sessionId,
          ...modeOf(getState()),
        });
        adopt(session);
        return session;
      } catch (err) {
        fail(err);
        return null;
      }
    },
  };
}
