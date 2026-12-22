/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('./state.js').Action} Action */
/** @typedef {import('./state.js').Route} Route */
/** @typedef {import('../../../protocol.js').Attachment} Attachment */

// Where the text of a new session waits while no session holds it
const NEW_SESSION_DRAFT = 'new';

/**
 * @param {AppState} state
 * @param {string} sessionId
 * @returns {boolean} the session is live and nothing was sent to it
 */
export function isUnstarted(state, sessionId) {
  return state.sessions.some((session) => session.id === sessionId && !session.started);
}

/**
 * @param {AppState} state
 * @returns {Set<string>} the live sessions nothing was sent to
 */
export function unstartedIds(state) {
  return new Set(state.sessions.filter((session) => !session.started).map((session) => session.id));
}

/**
 * @param {AppState} state
 * @param {import('./state.js').Route} next
 * @returns {string|null} the session nothing was sent to that the route leaves, which leaving closes
 */
export function leftUnstarted(state, next) {
  const { route } = state;
  if (route.view !== 'session' || (next.view === 'session' && next.id === route.id)) {
    return null;
  }
  return isUnstarted(state, route.id) ? route.id : null;
}

/**
 * @param {AppState} state
 * @param {import('./state.js').Route} next
 * @returns {string|null} the session nothing was sent to that the route opens, coming from elsewhere
 */
export function enteredUnstarted(state, next) {
  const { route } = state;
  if (next.view !== 'session' || (route.view === 'session' && route.id === next.id)) {
    return null;
  }
  return isUnstarted(state, next.id) ? next.id : null;
}

/**
 * A session nothing was sent to has no transcript, so once it is gone there is nothing to show.
 * @param {AppState} state
 * @param {Set<string>} unstarted the sessions nothing was sent to in the list before
 * @returns {boolean} the session on screen was one of them and is gone
 */
export function goneUnstarted(state, unstarted) {
  const { route } = state;
  return (
    route.view === 'session' &&
    unstarted.has(route.id) &&
    !state.sessions.some((session) => session.id === route.id)
  );
}

/**
 * A session nothing was sent to is closed when the page leaves it, and the text written there
 * waits for the next new session.
 * @param {object} deps
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 * @param {(sessionId: string) => Promise<unknown>} deps.closeUnstarted
 * @param {() => void} deps.saveDrafts
 * @param {(hash: string) => void} deps.navigate
 * @param {(text: string, attachments: Attachment[], options?: {shell?: boolean, target?: string}) => Promise<boolean>} deps.send
 */
export function createUnstarted({
  getState,
  dispatch,
  closeUnstarted,
  saveDrafts,
  navigate,
  send,
}) {
  /** @type {Set<string>} the sessions a send is on its way to */
  const sendingTo = new Set();
  /** @type {Set<string>} the sessions nothing was sent to in the last list */
  let lastUnstarted = new Set();

  /** @param {string} sessionId */
  function closeLeft(sessionId) {
    dispatch({ type: 'draft/moved', from: sessionId, to: NEW_SESSION_DRAFT });
    // A failed close is left to the server, which closes a session no tab follows
    closeUnstarted(sessionId).catch(() => {});
  }

  return {
    /**
     * A session left while a send is on its way to it stays as it is until the send ends, as the
     * text carried to the next new session would be a message already sent.
     * @param {Route} next
     */
    carryNewDraft(next) {
      const state = getState();
      const left = leftUnstarted(state, next);
      const closing = left !== null && !sendingTo.has(left) ? left : null;
      const entered = enteredUnstarted(state, next);
      if (closing !== null) {
        closeLeft(closing);
      }
      if (entered !== null && !state.drafts[entered]) {
        dispatch({ type: 'draft/moved', from: NEW_SESSION_DRAFT, to: entered });
      }
      if (closing !== null || entered !== null) {
        saveDrafts();
      }
    },
    /** @returns {boolean} whether the page left the session on screen, which is gone */
    leaveGone() {
      const state = getState();
      const gone = goneUnstarted(state, lastUnstarted);
      lastUnstarted = unstartedIds(state);
      if (gone && state.route.view === 'session') {
        dispatch({ type: 'draft/moved', from: state.route.id, to: NEW_SESSION_DRAFT });
        saveDrafts();
        navigate('#/');
      }
      return gone;
    },
    /**
     * A failed send leaves its session with nothing sent to it, so one left meanwhile closes as
     * any other.
     * @param {string} text
     * @param {Attachment[]} attachments
     * @param {{shell?: boolean, target?: string}} [options]
     * @returns {Promise<boolean>} whether the message went out
     */
    async send(text, attachments, options) {
      const target = options?.target;
      if (target === undefined) {
        return send(text, attachments, options);
      }
      sendingTo.add(target);
      const sent = await send(text, attachments, options);
      sendingTo.delete(target);
      if (!sent) {
        const state = getState();
        const onScreen = state.route.view === 'session' && state.route.id === target;
        if (!onScreen && isUnstarted(state, target)) {
          closeLeft(target);
          saveDrafts();
        }
      }
      return sent;
    },
  };
}
