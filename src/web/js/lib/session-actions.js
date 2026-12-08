import { newSessionCwd } from './selectors.js';
import { ApiError } from '../net/api.js';

/** @typedef {import('./store.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').ImageAttachment} ImageAttachment */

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
 * @param {ImageAttachment[]} images
 * @param {boolean} shell
 * @returns {{prompt: string, images?: ImageAttachment[], shell?: boolean}}
 */
function promptOf(text, images, shell) {
  if (shell) {
    return { prompt: text, shell: true };
  }
  return images.length > 0 ? { prompt: text, images } : { prompt: text };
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
     * @param {ImageAttachment[]} images
     * @param {{shell?: boolean}} [options] shell: text is a `!` command, without the `!`
     * @returns {Promise<boolean>} whether the message went out
     */
    async send(text, images, { shell = false } = {}) {
      const state = getState();
      const { route } = state;
      try {
        if (route.view === 'session' && state.sessions.some((item) => item.id === route.id)) {
          await api.send(route.id, text, images, shell);
        } else if (route.view === 'draft') {
          const created = await api.createSession({
            ...modeOf(state),
            ...picksOf(state),
            cwd: newSessionCwd(state),
            ...promptOf(text, images, shell),
          });
          adopt(created.session);
        } else if (route.view === 'session') {
          try {
            const resumed = await api.createSession({
              resume: route.id,
              ...modeOf(state),
              ...promptOf(text, images, shell),
            });
            adopt(resumed.session);
          } catch (err) {
            // Another tab resumed it first: the session is live, so the message goes to it.
            if (!(err instanceof ApiError && err.code === 'already_live')) {
              throw err;
            }
            await api.send(route.id, text, images, shell);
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
