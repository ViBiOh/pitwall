import { SHOWN_SERVER_FIELDS } from '../mcp.js';
import { unfoldAwaiting } from '../projects.js';
import { sameRows } from '../rows.js';
import { isLiveId } from '../selectors.js';
import { dropSession, keepSessions, without } from '../state.js';
import { SHOWN_TASK_FIELDS } from '../tasks.js';
import { appendTrace } from '../trace.js';
import { applyEvents, applyProgress, applyReset, emptyTranscript } from '../transcript.js';

/** @typedef {import('../state.js').AppState} AppState */
/** @typedef {import('../state.js').Action} Action */
/** @typedef {import('../transcript.js').Transcript} Transcript */

/**
 * @param {AppState} state
 * @param {string} sessionId
 * @returns {Transcript}
 */
function liveOf(state, sessionId) {
  return state.live[sessionId] ?? emptyTranscript(sessionId);
}

/**
 * @param {AppState} state
 * @param {import('../state.js').SessionSummary[]} sessions
 * @param {import('../state.js').PlanQuota|null} quota
 * @returns {AppState}
 */
function withSessions(state, sessions, quota) {
  const liveIds = new Set(sessions.map((session) => session.id));
  const attention = state.attention.filter((sessionId) => liveIds.has(sessionId));
  return {
    ...keepSessions(state, liveIds),
    sessions,
    snapshot: 'seen',
    quota,
    attention: attention.length === state.attention.length ? state.attention : attention,
    folded: unfoldAwaiting(state.folded, state.sessions, sessions),
  };
}

/**
 * @param {AppState} state
 * @param {string} sessionId
 * @param {import('../state.js').McpServerView[]} servers
 * @returns {AppState}
 */
function withServers(state, sessionId, servers) {
  const before = state.mcp[sessionId];
  if (before && sameRows(before, servers, SHOWN_SERVER_FIELDS)) {
    return state;
  }
  return { ...state, mcp: { ...state.mcp, [sessionId]: servers } };
}

/**
 * @param {AppState} state
 * @param {Action} action
 * @returns {AppState}
 */
export function reduceSession(state, action) {
  switch (action.type) {
    case 'stream/sessions':
      return withSessions(state, action.sessions, action.quota ?? null);
    case 'session/adopted':
      return withSessions(
        state,
        [action.session, ...state.sessions.filter((session) => session.id !== action.session.id)],
        state.quota,
      );
    case 'stream/reset':
      return {
        ...state,
        live: {
          ...state.live,
          [action.sessionId]: applyReset(liveOf(state, action.sessionId), action.data),
        },
        tasks: without(state.tasks, action.sessionId),
        lastEventIds: without(state.lastEventIds, action.sessionId),
      };
    case 'stream/events': {
      const last = action.entries.at(-1);
      if (!last) {
        return state;
      }
      const events = action.entries.map((entry) => entry.event);
      return {
        ...state,
        live: {
          ...state.live,
          [action.sessionId]: applyEvents(liveOf(state, action.sessionId), events),
        },
        lastEventIds: { ...state.lastEventIds, [action.sessionId]: last.frameId },
      };
    }
    case 'stream/progress': {
      const current = state.live[action.sessionId];
      if (!current) {
        return state;
      }
      return {
        ...state,
        live: { ...state.live, [action.sessionId]: applyProgress(current, action.data) },
      };
    }
    case 'stream/replayed':
      return state.replayed === action.sessionId ? state : { ...state, replayed: action.sessionId };
    case 'stream/tasks': {
      if (sameRows(state.tasks[action.sessionId] ?? [], action.tasks, SHOWN_TASK_FIELDS)) {
        return state;
      }
      const ended = action.tasks.length === 0;
      return {
        ...state,
        tasks: ended
          ? without(state.tasks, action.sessionId)
          : { ...state.tasks, [action.sessionId]: action.tasks },
        ui: ended && state.ui.popover === 'tasks' ? { ...state.ui, popover: null } : state.ui,
      };
    }
    case 'stream/mcp':
    case 'mcp/loaded':
      return withServers(state, action.sessionId, action.servers);
    case 'skills/loaded':
      return isLiveId(state, action.sessionId)
        ? { ...state, skills: { ...state.skills, [action.sessionId]: action.skills } }
        : state;
    case 'stream/models': {
      const before = state.models[action.sessionId] ?? [];
      if (JSON.stringify(before) === JSON.stringify(action.models)) {
        return state;
      }
      return {
        ...state,
        models:
          action.models.length === 0
            ? without(state.models, action.sessionId)
            : { ...state.models, [action.sessionId]: action.models },
      };
    }
    case 'stream/trace': {
      if (state.info === null) {
        return state;
      }
      const entries = state.trace.sessionId === action.sessionId ? state.trace.entries : [];
      const kept = appendTrace(entries, action.entries, state.info.limits.traceMaxEntries);
      return { ...state, trace: { sessionId: action.sessionId, entries: kept } };
    }
    case 'stream/gone':
    case 'session/dropped':
      return dropSession(state, action.sessionId);
    case 'attention/added':
      return { ...state, attention: [...new Set([...state.attention, ...action.ids])] };
    case 'attention/cleared':
      return state.attention.includes(action.sessionId)
        ? {
            ...state,
            attention: state.attention.filter((sessionId) => sessionId !== action.sessionId),
          }
        : state;
    default:
      return state;
  }
}
