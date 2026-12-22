/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('./state.js').Action} Action */
/** @typedef {import('./sse-parser.js').SseFrame} SseFrame */
/** @typedef {import('../net/stream.js').StreamState} StreamState */
/**
 * @typedef {object} StreamOptions
 * @property {string|null} sessionId
 * @property {boolean} trace
 * @property {string|null} lastEventId
 * @property {(frame: SseFrame) => void} onFrame
 * @property {(state: StreamState) => void} onState
 */

/**
 * The server answers `session_gone` once and never attaches that stream to the session again,
 * so a session that comes back (resumed by a send or from another tab) needs a fresh stream.
 * @param {object} current
 * @param {boolean} current.open
 * @param {string|null} current.sessionId
 * @param {boolean} current.trace
 * @param {boolean} current.gone the server reported the stream's session gone
 * @param {object} wanted
 * @param {string|null} wanted.sessionId
 * @param {boolean} wanted.trace
 * @param {string[]} liveIds
 * @returns {boolean}
 */
export function needsNewStream(current, wanted, liveIds) {
  if (!current.open || current.sessionId !== wanted.sessionId || current.trace !== wanted.trace) {
    return true;
  }
  return current.gone && wanted.sessionId !== null && liveIds.includes(wanted.sessionId);
}

/**
 * Keeps one event stream open on what the screen shows: the open session, and the activity trace
 * while its panel is. Callbacks of a stream that was replaced are dropped.
 * @param {object} deps
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 * @param {(options: StreamOptions) => {close: () => void}} deps.open
 * @param {() => void} deps.flushFeed settles what the old stream delivered before it is closed
 * @param {(frame: SseFrame) => void} deps.onFrame
 * @param {() => void} deps.onUnauthorized
 */
export function createStreamController({
  getState,
  dispatch,
  open,
  flushFeed,
  onFrame,
  onUnauthorized,
}) {
  /** @type {{close: () => void}|null} */
  let stream = null;
  /** @type {string|null} */
  let session = null;
  let trace = false;
  let gone = false;
  let generation = 0;

  /** @returns {string|null} */
  function wantedSession() {
    const { route } = getState();
    return route.view === 'session' ? route.id : null;
  }

  function wantsTrace() {
    const state = getState();
    const wanted = wantedSession();
    return (
      state.ui.activityOpen &&
      wanted !== null &&
      state.sessions.some((candidate) => candidate.id === wanted)
    );
  }

  /** @param {StreamState} state */
  function onState(state) {
    if (state === 'unauthorized') {
      onUnauthorized();
      return;
    }
    dispatch({ type: 'connection/changed', value: state });
  }

  function sync() {
    const wanted = wantedSession();
    const withTrace = wantsTrace();
    const liveIds = getState().sessions.map((candidate) => candidate.id);
    const current = { open: stream !== null, sessionId: session, trace, gone };
    if (!needsNewStream(current, { sessionId: wanted, trace: withTrace }, liveIds)) {
      return;
    }
    flushFeed();
    stream?.close();
    session = wanted;
    trace = withTrace;
    gone = false;
    generation += 1;
    const own = generation;
    stream = open({
      sessionId: wanted,
      trace: withTrace,
      lastEventId: wanted === null ? null : (getState().lastEventIds[wanted] ?? null),
      onFrame: (frame) => {
        if (own === generation) {
          onFrame(frame);
        }
      },
      onState: (state) => {
        if (own === generation) {
          onState(state);
        }
      },
    });
  }

  return {
    sync,
    /** Opens a new stream even when the wanted one has not changed. */
    restart() {
      stream?.close();
      stream = null;
      sync();
    },
    /** Closes the stream and forgets what it followed. */
    reset() {
      stream?.close();
      stream = null;
      session = null;
      trace = false;
      gone = false;
      generation += 1;
    },
    /** @returns {string|null} the session the open stream follows */
    session: () => session,
    /** The followed session ended. */
    markGone() {
      gone = true;
    },
  };
}
