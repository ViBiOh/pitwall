import { HTTP_NOT_FOUND } from '../constants.js';
import { explain, isApiError } from '../net/api.js';
import { transcriptFromEvents } from './transcript.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('./state.js').Action} Action */

/**
 * Loads the transcript of a past session the route points at.
 * @param {object} deps
 * @param {ReturnType<typeof import('../net/api.js').createApi>['historyOf']} deps.historyOf
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 */
export function createHistoryLoader({ historyOf, getState, dispatch }) {
  /** @param {string} sessionId */
  async function load(sessionId) {
    dispatch({ type: 'history/loading', sessionId });
    try {
      const data = await historyOf(sessionId);
      dispatch({
        type: 'history/loaded',
        sessionId,
        value: transcriptFromEvents(
          sessionId,
          data.events,
          data.trimmed,
          data.session.cwd,
          data.session.harness,
        ),
      });
    } catch (err) {
      const message = isApiError(err, { status: HTTP_NOT_FOUND })
        ? 'Session not found'
        : explain(err);
      dispatch({ type: 'history/loaded', sessionId, value: { error: message } });
    }
  }

  return {
    load,
    /** Loads what the route needs once the live list is known and does not hold it. */
    ensureRouteData() {
      const state = getState();
      const { route } = state;
      if (route.view !== 'session' || state.snapshot !== 'seen') {
        return;
      }
      const live = state.sessions.some((session) => session.id === route.id);
      if (!live && !state.history[route.id]) {
        load(route.id);
      }
    },
    /** @param {string} sessionId */
    retry(sessionId) {
      dispatch({ type: 'history/invalidated', sessionId });
      load(sessionId);
    },
  };
}
