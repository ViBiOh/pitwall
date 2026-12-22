import { HISTORY_CACHE_MAX } from '../../constants.js';
import { without } from '../state.js';

/** @typedef {import('../state.js').AppState} AppState */
/** @typedef {import('../state.js').Action} Action */
/** @typedef {import('../state.js').HistoryEntry} HistoryEntry */
/** @typedef {import('../state.js').Route} Route */

const EMPTY_PAST = { items: [], hasMore: false, nextOffset: 0, loading: false };

/**
 * Most recently used last; the session on screen is never evicted.
 * @param {Record<string, HistoryEntry>} history
 * @param {string} sessionId
 * @param {HistoryEntry} value
 * @param {Route} route
 * @returns {Record<string, HistoryEntry>}
 */
function remember(history, sessionId, value, route) {
  const next = { ...without(history, sessionId), [sessionId]: value };
  const open = route.view === 'session' ? route.id : null;
  let surplus = Object.keys(next).length - HISTORY_CACHE_MAX;
  for (const key of Object.keys(next)) {
    if (surplus <= 0) {
      break;
    }
    if (key !== open && key !== sessionId) {
      delete next[key];
      surplus -= 1;
    }
  }
  return next;
}

/**
 * @param {AppState} state
 * @param {Action} action
 * @returns {AppState}
 */
export function reducePast(state, action) {
  switch (action.type) {
    case 'past/loading':
      return { ...state, past: { ...state.past, loading: true } };
    case 'past/failed':
      return { ...state, past: { ...state.past, loading: false } };
    case 'past/loaded': {
      if (action.cwd !== state.projectFilter || action.archived !== state.showArchived) {
        return state;
      }
      const known = new Set(state.past.items.map((item) => item.id));
      const fresh = action.items.filter((item) => !known.has(item.id));
      return {
        ...state,
        past: {
          items: action.append ? [...state.past.items, ...fresh] : action.items,
          hasMore: action.hasMore,
          nextOffset: action.nextOffset,
          loading: false,
        },
      };
    }
    case 'filter/changed':
      return { ...state, projectFilter: action.value, past: EMPTY_PAST };
    case 'archived/changed':
      return { ...state, showArchived: action.value, past: EMPTY_PAST };
    case 'history/loading':
      return {
        ...state,
        history: remember(state.history, action.sessionId, { loading: true }, state.route),
      };
    case 'history/loaded':
      if (!('loading' in (state.history[action.sessionId] ?? {}))) {
        return state;
      }
      return {
        ...state,
        history: remember(state.history, action.sessionId, action.value, state.route),
      };
    case 'history/invalidated':
      return { ...state, history: without(state.history, action.sessionId) };
    default:
      return state;
  }
}
