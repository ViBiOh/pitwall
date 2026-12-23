import { diffSummaries } from './attention.js';
import { agentLabel } from './selectors.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('./state.js').Action} Action */
/** @typedef {import('./sse-parser.js').SseFrame} SseFrame */
/** @typedef {import('./attention.js').Attention} Attention */
/** @typedef {import('../../../protocol.js').SessionEvent} SessionEvent */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').TraceEntry} TraceEntry */
/** @typedef {import('../../../protocol.js').ResetData} ResetData */
/** @typedef {{kind: 'event', sessionId: string, event: SessionEvent, frameId: string}} QueuedEvent */
/** @typedef {{kind: 'trace', sessionId: string, entry: TraceEntry}} QueuedTrace */
/** @typedef {{kind: 'reset', sessionId: string, data: ResetData}} QueuedReset */

/**
 * A session nothing was sent to has no transcript, so its coming and going leaves the past list as it was.
 * @param {{id: string, started: boolean}[]} sessions live sessions
 * @param {number|undefined} historyRevision grows whenever any client archives or deletes a past session
 * @returns {string} differs whenever the past list may have changed under the client
 */
export function pastListKey(sessions, historyRevision) {
  const started = sessions.filter((session) => session.started).map((session) => session.id);
  return `${historyRevision}:${started.join()}`;
}

/**
 * Turns stream frames into store actions. Events, trace lines and resets wait for the next frame
 * of the screen, in arrival order, so a reset never paints an empty transcript.
 * @param {object} deps
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 * @param {(flush: () => void) => void} deps.schedule runs the flush soon, once per request
 * @param {() => string|null} deps.followedSession the session the open stream follows
 * @param {() => void} deps.markGone the followed session ended
 * @param {() => string|null} deps.openSessionId the session on screen
 * @param {() => boolean} deps.isHidden the tab is in the background
 * @param {(text: string) => void} deps.announce
 * @param {(item: Attention) => void} deps.notify may throw, a refused notification is not an error here
 * @param {() => void} deps.afterSessions stream and route follow-ups once the list is in the store
 * @param {() => void} deps.loadPast
 * @param {() => void} deps.afterGone
 */
export function createFeed({
  getState,
  dispatch,
  schedule,
  followedSession,
  markGone,
  openSessionId,
  isHidden,
  announce,
  notify,
  afterSessions,
  loadPast,
  afterGone,
}) {
  /** @type {(QueuedEvent|QueuedTrace|QueuedReset)[]} */
  let queue = [];
  let flushQueued = false;
  let pastKey = '';

  /** @type {{error: unknown}|null} */
  let failure = null;

  /**
   * Dispatches the entries together, or one by one when the batch throws before the state moved,
   * so a malformed event costs only itself.
   * @param {(entries: any[]) => Action} toAction
   * @param {any[]} entries
   */
  function dispatchEntries(toAction, entries) {
    const before = getState();
    try {
      dispatch(toAction(entries));
      return;
    } catch (error) {
      failure ??= { error };
      if (getState() !== before || entries.length === 1) {
        return;
      }
    }
    for (const entry of entries) {
      try {
        dispatch(toAction([entry]));
      } catch (error) {
        failure ??= { error };
      }
    }
  }

  /**
   * @param {QueuedEvent[]} events
   * @param {QueuedTrace[]} traces
   */
  function dispatchSegment(events, traces) {
    for (const sessionId of new Set(traces.map((item) => item.sessionId))) {
      const entries = traces.filter((item) => item.sessionId === sessionId);
      dispatchEntries(
        (list) => ({ type: 'stream/trace', sessionId, entries: list.map((item) => item.entry) }),
        entries,
      );
    }
    for (const sessionId of new Set(events.map((item) => item.sessionId))) {
      const entries = events
        .filter((item) => item.sessionId === sessionId)
        .map(({ event, frameId }) => ({ event, frameId }));
      dispatchEntries((list) => ({ type: 'stream/events', sessionId, entries: list }), entries);
    }
  }

  // Rethrows the first failure once every queued item had its turn: the schedule callback reports
  // it as uncaught, and a flush run by a frame reaches the stream's error handler.
  function flush() {
    flushQueued = false;
    const batch = queue;
    queue = [];
    failure = null;
    /** @type {QueuedEvent[]} */
    let events = [];
    /** @type {QueuedTrace[]} */
    let traces = [];
    for (const item of batch) {
      if (item.kind === 'reset') {
        dispatchSegment(events, traces);
        events = [];
        traces = [];
        try {
          dispatch({ type: 'stream/reset', sessionId: item.sessionId, data: item.data });
        } catch (error) {
          failure ??= { error };
        }
      } else if (item.kind === 'event') {
        events.push(item);
      } else {
        traces.push(item);
      }
    }
    dispatchSegment(events, traces);
    if (failure !== null) {
      throw failure.error;
    }
  }

  /** @param {QueuedEvent|QueuedTrace|QueuedReset} item */
  function enqueue(item) {
    queue.push(item);
    if (!flushQueued) {
      flushQueued = true;
      schedule(flush);
    }
  }

  /**
   * @param {SessionSummary[]} sessions
   * @param {number} historyRevision grows whenever any client archives or deletes a past session
   * @param {import('../../../protocol.js').PlanQuota|null} quota
   */
  function handleSessions(sessions, historyRevision, quota) {
    const state = getState();
    const previous = state.snapshot === 'seen' ? state.sessions : null;
    const openId = openSessionId();
    const found = diffSummaries(previous, sessions, (session) => agentLabel(state, session));
    dispatch({ type: 'stream/sessions', sessions, quota });
    const hidden = isHidden();
    /** @type {string[]} */
    const added = [];
    for (const item of found) {
      if (item.kind !== 'failed') {
        announce(item.title);
      }
      if (hidden || openId !== item.sessionId) {
        added.push(item.sessionId);
        if (state.notify === 'on') {
          try {
            notify(item);
          } catch {
            // A browser that refuses or breaks a notification must not stop the session list from updating.
          }
        }
      }
    }
    if (added.length > 0) {
      dispatch({ type: 'attention/added', ids: added });
    }
    afterSessions();
    const key = pastListKey(sessions, historyRevision);
    if (key !== pastKey) {
      pastKey = key;
      loadPast();
    }
  }

  return {
    flush,
    /** forgets queued frames and the past list the client last asked for, after signing out */
    reset() {
      queue = [];
      pastKey = '';
    },
    /** @param {SseFrame} frame */
    handleFrame(frame) {
      /** @type {any} */
      let data;
      try {
        data = JSON.parse(frame.data);
      } catch {
        return;
      }
      const followed = followedSession();
      /** @type {{error: unknown}|null} */
      let flushFailure = null;
      if (frame.event !== 'event' && frame.event !== 'trace' && frame.event !== 'reset') {
        try {
          flush();
        } catch (error) {
          flushFailure = { error };
        }
      }
      switch (frame.event) {
        case 'hello':
          dispatch({
            type: 'stream/hello',
            bootId: data.bootId,
            protocol: data.protocol,
            version: data.version,
          });
          break;
        case 'sessions':
          handleSessions(data.sessions, data.historyRevision, data.quota);
          break;
        case 'reset':
          enqueue({ kind: 'reset', sessionId: data.sessionId, data });
          break;
        case 'event':
          if (followed !== null) {
            enqueue({ kind: 'event', sessionId: followed, event: data, frameId: frame.id ?? '' });
          }
          break;
        case 'progress':
          if (followed !== null) {
            dispatch({ type: 'stream/progress', sessionId: followed, data });
          }
          break;
        case 'trace':
          enqueue({ kind: 'trace', sessionId: data.sessionId, entry: data.entry });
          break;
        case 'tasks':
          dispatch({ type: 'stream/tasks', sessionId: data.sessionId, tasks: data.tasks });
          // The server sends the tasks right after the replay, whose events this frame flushed
          if (data.sessionId === followed) {
            dispatch({ type: 'stream/replayed', sessionId: data.sessionId });
          }
          break;
        case 'mcp':
          dispatch({ type: 'stream/mcp', sessionId: data.sessionId, servers: data.servers });
          break;
        case 'models':
          dispatch({ type: 'stream/models', sessionId: data.sessionId, models: data.models });
          break;
        case 'session_gone':
          if (data.sessionId === followed) {
            markGone();
          }
          dispatch({ type: 'stream/gone', sessionId: data.sessionId });
          afterGone();
          break;
      }
      if (flushFailure !== null) {
        throw flushFailure.error;
      }
    },
  };
}
