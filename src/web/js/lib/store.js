import { HISTORY_CACHE_MAX, PROTOCOL_VERSION } from '../constants.js';
import { sameServers } from './mcp.js';
import { unfoldAwaiting } from './projects.js';
import { sameTasks } from './tasks.js';
import { appendTrace } from './trace.js';
import { applyEvents, applyProgress, applyReset, emptyTranscript } from './transcript.js';

/** @typedef {'tasks'|'mcp'|'terminal'|'compact'} Popover */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */
/** @typedef {import('../../../protocol.js').ServerInfo} ServerInfo */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../../../protocol.js').SessionEvent} SessionEvent */
/** @typedef {import('../../../protocol.js').ResetData} ResetData */
/** @typedef {import('../../../protocol.js').ProgressData} ProgressData */
/** @typedef {import('../../../protocol.js').BackgroundTask} BackgroundTask */
/** @typedef {import('../../../protocol.js').McpServerView} McpServerView */
/** @typedef {import('../../../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../../../protocol.js').EffortLevel} EffortLevel */
/** @typedef {import('../../../protocol.js').Skill} Skill */
/** @typedef {import('../../../protocol.js').TraceEntry} TraceEntry */
/** @typedef {import('./transcript.js').Transcript} Transcript */
/** @typedef {Transcript|{error: string}|{loading: true}} HistoryEntry */
/** @typedef {{view: 'home'} | {view: 'draft'} | {view: 'session', id: string}} Route */
/** @typedef {{kind: 'delete', id: string, title: string, cwd: string} | {kind: 'cleanup', cwd: string|null} | {kind: 'image', sessionId: string, uuid: string, index: number, label: string}} Dialog */
/** @typedef {import('../net/stream.js').StreamState} Connection */
/**
 * @typedef {object} AppState
 * @property {'loading'|'login'|'ready'} boot
 * @property {string|null} loginError
 * @property {ServerInfo|null} info
 * @property {string|null} pageVersion  server version this page was loaded from
 * @property {boolean} outdated        the server runs another version or protocol than this page
 * @property {string|null} lastName server name seen on an earlier visit, for the login screen
 * @property {Connection} connection
 * @property {string|null} bootId
 * @property {SessionSummary[]} sessions
 * @property {'none'|'seen'} snapshot  whether a sessions frame has ever arrived
 * @property {{items: PastSession[], hasMore: boolean, nextOffset: number, loading: boolean}} past
 * @property {Route} route
 * @property {Record<string, Transcript>} live
 * @property {string|null} replayed the session whose history the open stream has finished replaying
 * @property {Record<string, BackgroundTask[]>} tasks live background tasks of the sessions with any
 * @property {Record<string, McpServerView[]>} mcp MCP servers of the sessions the stream has reported on
 * @property {Record<string, ModelOption[]>} models models Claude Code offers, for the sessions whose list arrived
 * @property {Record<string, Skill[]>} skills skills of the live sessions, as last read from the server
 * @property {{sessionId: string|null, entries: TraceEntry[]}} trace activity of the session the stream follows, empty unless the panel is open
 * @property {Record<string, HistoryEntry>} history
 * @property {Record<string, string>} lastEventIds
 * @property {Record<string, string>} drafts
 * @property {PermissionMode|null} draftMode mode for the next session, null before the server info arrives
 * @property {ModelOption[]} draftModels models a new session can start on, as the latest session reported them
 * @property {string|null} draftModel model picked for the new session, null for the default
 * @property {EffortLevel|null} draftEffort level picked for the new session, null for the server's default
 * @property {string|null} draftCwd      directory chosen for the next new session
 * @property {string|null} lastCwd       directory of the session created last
 * @property {string|null} projectFilter sidebar filter, null for every project
 * @property {boolean} showArchived     list archived past sessions too
 * @property {string[]} attention
 * @property {'off'|'on'|'denied'|'unsupported'} notify
 * @property {string} theme   the id of a theme, which the server may not have
 * @property {string[]} folded  the project directories folded in the sidebar
 * @property {{drawerOpen: boolean, helpOpen: boolean, pickerOpen: boolean, switcherOpen: boolean, popover: Popover|null, activityOpen: boolean, dialog: Dialog|null, toast: string|null, undoId: string|null, forceId: string|null, renameId: string|null, wake: {reply: string, count: number}|null}} ui  wake is the answer of a theme to a prompt that called its wake word, count tells two calls in a row apart, undoId is the session the toast offers to unarchive, forceId the one it offers to archive anyway, renameId the session whose title is being edited
 */
/**
 * @typedef {{type: 'boot/login', error: string|null}
 *   | {type: 'app/reset', error: string|null}
 *   | {type: 'boot/ready'}
 *   | {type: 'info/loaded', info: ServerInfo, preferredMode: string|null}
 *   | {type: 'info/refreshed', info: ServerInfo}
 *   | {type: 'name/restored', name: string|null}
 *   | {type: 'stream/state', state: Connection}
 *   | {type: 'stream/hello', bootId: string, protocol: number, version: string}
 *   | {type: 'stream/sessions', sessions: SessionSummary[]}
 *   | {type: 'stream/reset', sessionId: string, data: ResetData}
 *   | {type: 'stream/events', sessionId: string, entries: {event: SessionEvent, frameId: string}[]}
 *   | {type: 'stream/progress', sessionId: string, data: ProgressData}
 *   | {type: 'stream/tasks', sessionId: string, tasks: BackgroundTask[]}
 *   | {type: 'stream/replayed', sessionId: string}
 *   | {type: 'stream/mcp', sessionId: string, servers: McpServerView[]}
 *   | {type: 'stream/models', sessionId: string, models: ModelOption[]}
 *   | {type: 'skills/loaded', sessionId: string, skills: Skill[]}
 *   | {type: 'stream/trace', sessionId: string, entries: TraceEntry[]}
 *   | {type: 'stream/gone', sessionId: string}
 *   | {type: 'route/changed', route: Route}
 *   | {type: 'past/loading'}
 *   | {type: 'past/failed'}
 *   | {type: 'past/loaded', cwd: string|null, archived: boolean, items: PastSession[], hasMore: boolean, nextOffset: number, append: boolean}
 *   | {type: 'history/loading', sessionId: string}
 *   | {type: 'history/loaded', sessionId: string, value: Transcript|{error: string}}
 *   | {type: 'history/invalidate', sessionId: string}
 *   | {type: 'draft/changed', key: string, text: string}
 *   | {type: 'draft/restore', drafts: Record<string, string>}
 *   | {type: 'draft/dropped', keys: string[]}
 *   | {type: 'draftMode/changed', mode: PermissionMode}
 *   | {type: 'draftModels/loaded', models: ModelOption[]}
 *   | {type: 'draftModel/changed', model: string}
 *   | {type: 'draftEffort/changed', effort: EffortLevel}
 *   | {type: 'draftCwd/changed', cwd: string|null}
 *   | {type: 'lastCwd/changed', cwd: string|null}
 *   | {type: 'filter/changed', cwd: string|null}
 *   | {type: 'archived/changed', show: boolean}
 *   | {type: 'attention/add', ids: string[]}
 *   | {type: 'attention/clear', sessionId: string}
 *   | {type: 'notify/changed', value: AppState['notify']}
 *   | {type: 'theme/changed', theme: AppState['theme']}
 *   | {type: 'folded/changed', folded: string[]}
 *   | {type: 'ui/drawer', open: boolean}
 *   | {type: 'ui/help', open: boolean}
 *   | {type: 'ui/picker', open: boolean}
 *   | {type: 'ui/switcher', open: boolean}
 *   | {type: 'ui/popover', popover: Popover|null}
 *   | {type: 'ui/rename', sessionId: string|null}
 *   | {type: 'ui/activity', open: boolean}
 *   | {type: 'ui/dialog', dialog: Dialog|null}
 *   | {type: 'ui/toast', message: string|null, undoId?: string, forceId?: string}
 *   | {type: 'ui/wake', reply: string|null}} Action
 */

/** @type {AppState} */
export const initialState = {
  boot: 'loading',
  loginError: null,
  info: null,
  pageVersion: null,
  outdated: false,
  lastName: null,
  connection: 'connecting',
  bootId: null,
  sessions: [],
  snapshot: 'none',
  past: { items: [], hasMore: false, nextOffset: 0, loading: false },
  route: { view: 'home' },
  live: {},
  replayed: null,
  tasks: {},
  mcp: {},
  models: {},
  skills: {},
  trace: { sessionId: null, entries: [] },
  history: {},
  lastEventIds: {},
  drafts: {},
  draftMode: null,
  draftModels: [],
  draftModel: null,
  draftEffort: null,
  draftCwd: null,
  lastCwd: null,
  projectFilter: null,
  showArchived: false,
  attention: [],
  notify: 'off',
  theme: 'default',
  folded: [],
  ui: {
    drawerOpen: false,
    helpOpen: false,
    pickerOpen: false,
    switcherOpen: false,
    popover: null,
    activityOpen: false,
    dialog: null,
    toast: null,
    undoId: null,
    forceId: null,
    renameId: null,
    wake: null,
  },
};

/**
 * @template T
 * @param {Record<string, T>} record
 * @param {string} key
 * @returns {Record<string, T>}
 */
function without(record, key) {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/**
 * @template T
 * @param {Record<string, T>} record
 * @param {Set<string>} ids
 * @returns {Record<string, T>} the record itself when every key is kept
 */
function onlyIds(record, ids) {
  const entries = Object.entries(record);
  const kept = entries.filter(([key]) => ids.has(key));
  return kept.length === entries.length ? record : Object.fromEntries(kept);
}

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
 * @param {string} sessionId
 * @returns {Transcript}
 */
function liveOf(state, sessionId) {
  return state.live[sessionId] ?? emptyTranscript(sessionId);
}

/**
 * @param {AppState} state
 * @param {Action} action
 * @returns {AppState}
 */
export function reducer(state, action) {
  switch (action.type) {
    case 'boot/login':
      return { ...state, boot: 'login', loginError: action.error };
    case 'app/reset':
      return {
        ...initialState,
        boot: 'login',
        loginError: action.error,
        lastName: state.lastName,
        drafts: state.drafts,
        theme: state.theme,
        folded: state.folded,
      };
    case 'boot/ready':
      return { ...state, boot: 'ready', loginError: null };
    case 'info/loaded': {
      const { info, preferredMode } = action;
      const preferred = info.permissionModes.find((mode) => mode === preferredMode);
      return {
        ...state,
        info,
        pageVersion: info.version,
        draftMode: preferred ?? info.defaultPermissionMode,
      };
    }
    case 'info/refreshed':
      return { ...state, info: action.info };
    case 'name/restored':
      return { ...state, lastName: action.name };
    case 'stream/state':
      return { ...state, connection: action.state };
    case 'stream/hello': {
      const emptyTrace = initialState.trace;
      const outdated =
        action.protocol !== PROTOCOL_VERSION ||
        (state.pageVersion !== null && action.version !== state.pageVersion);
      if (state.bootId !== null && state.bootId !== action.bootId) {
        return {
          ...state,
          outdated,
          bootId: action.bootId,
          replayed: null,
          live: {},
          tasks: {},
          mcp: {},
          models: {},
          skills: {},
          trace: emptyTrace,
          lastEventIds: {},
        };
      }
      // A hello opens every stream, before its replay
      return { ...state, outdated, bootId: action.bootId, replayed: null, trace: emptyTrace };
    }
    case 'stream/sessions': {
      const liveIds = new Set(action.sessions.map((session) => session.id));
      const attention = state.attention.filter((sessionId) => liveIds.has(sessionId));
      return {
        ...state,
        sessions: action.sessions,
        snapshot: 'seen',
        attention: attention.length === state.attention.length ? state.attention : attention,
        folded: unfoldAwaiting(state.folded, state.sessions, action.sessions),
        live: onlyIds(state.live, liveIds),
        tasks: onlyIds(state.tasks, liveIds),
        mcp: onlyIds(state.mcp, liveIds),
        models: onlyIds(state.models, liveIds),
        skills: onlyIds(state.skills, liveIds),
        lastEventIds: onlyIds(state.lastEventIds, liveIds),
      };
    }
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
      if (sameTasks(state.tasks[action.sessionId] ?? [], action.tasks)) {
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
    case 'stream/mcp': {
      const before = state.mcp[action.sessionId];
      if (before && sameServers(before, action.servers)) {
        return state;
      }
      return { ...state, mcp: { ...state.mcp, [action.sessionId]: action.servers } };
    }
    case 'skills/loaded':
      return state.sessions.some((session) => session.id === action.sessionId)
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
      return {
        ...state,
        live: without(state.live, action.sessionId),
        tasks: without(state.tasks, action.sessionId),
        mcp: without(state.mcp, action.sessionId),
        models: without(state.models, action.sessionId),
        skills: without(state.skills, action.sessionId),
        trace: state.trace.sessionId === action.sessionId ? initialState.trace : state.trace,
        lastEventIds: without(state.lastEventIds, action.sessionId),
        history: without(state.history, action.sessionId),
      };
    case 'route/changed':
      return {
        ...state,
        route: action.route,
        // The picks hold for one new session
        ...(action.route.view !== 'draft' && { draftModel: null, draftEffort: null }),
        ui: {
          ...state.ui,
          drawerOpen: false,
          popover: null,
          // A rename asked from the sidebar opens its session first, so it survives that route
          renameId:
            action.route.view === 'session' && action.route.id === state.ui.renameId
              ? state.ui.renameId
              : null,
        },
      };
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
    case 'history/invalidate':
      return { ...state, history: without(state.history, action.sessionId) };
    case 'draft/changed':
      return { ...state, drafts: { ...state.drafts, [action.key]: action.text } };
    case 'draft/restore':
      return { ...state, drafts: { ...action.drafts, ...state.drafts } };
    case 'draft/dropped': {
      const dropped = new Set(action.keys);
      const kept = Object.entries(state.drafts).filter(([key]) => !dropped.has(key));
      return kept.length === Object.keys(state.drafts).length
        ? state
        : { ...state, drafts: Object.fromEntries(kept) };
    }
    case 'draftMode/changed':
      return { ...state, draftMode: action.mode };
    case 'draftModels/loaded':
      return { ...state, draftModels: action.models };
    case 'draftModel/changed':
      // The level picked for the model before may be one the new model does not take
      return { ...state, draftModel: action.model, draftEffort: null };
    case 'draftEffort/changed':
      return { ...state, draftEffort: action.effort };
    case 'draftCwd/changed':
      return { ...state, draftCwd: action.cwd };
    case 'lastCwd/changed':
      return { ...state, lastCwd: action.cwd };
    case 'filter/changed':
      return {
        ...state,
        projectFilter: action.cwd,
        past: { items: [], hasMore: false, nextOffset: 0, loading: false },
      };
    case 'archived/changed':
      return {
        ...state,
        showArchived: action.show,
        past: { items: [], hasMore: false, nextOffset: 0, loading: false },
      };
    case 'attention/add':
      return { ...state, attention: [...new Set([...state.attention, ...action.ids])] };
    case 'attention/clear':
      return state.attention.includes(action.sessionId)
        ? {
            ...state,
            attention: state.attention.filter((sessionId) => sessionId !== action.sessionId),
          }
        : state;
    case 'notify/changed':
      return { ...state, notify: action.value };
    case 'theme/changed':
      return { ...state, theme: action.theme };
    case 'folded/changed':
      return { ...state, folded: action.folded };
    case 'ui/drawer':
      return { ...state, ui: { ...state.ui, drawerOpen: action.open } };
    case 'ui/help':
      return { ...state, ui: { ...state.ui, helpOpen: action.open } };
    case 'ui/picker':
      return { ...state, ui: { ...state.ui, pickerOpen: action.open } };
    case 'ui/switcher':
      return { ...state, ui: { ...state.ui, switcherOpen: action.open } };
    case 'ui/popover':
      return { ...state, ui: { ...state.ui, popover: action.popover } };
    case 'ui/rename':
      return { ...state, ui: { ...state.ui, renameId: action.sessionId } };
    case 'ui/activity':
      return { ...state, ui: { ...state.ui, activityOpen: action.open } };
    case 'ui/dialog':
      return { ...state, ui: { ...state.ui, dialog: action.dialog } };
    case 'ui/toast':
      return {
        ...state,
        ui: {
          ...state.ui,
          toast: action.message,
          undoId: action.message === null ? null : (action.undoId ?? null),
          forceId: action.message === null ? null : (action.forceId ?? null),
        },
      };
    case 'ui/wake':
      return {
        ...state,
        ui: {
          ...state.ui,
          wake:
            action.reply === null
              ? null
              : { reply: action.reply, count: (state.ui.wake?.count ?? 0) + 1 },
        },
      };
    default:
      return state;
  }
}

/**
 * @template S, A
 * @param {(state: S, action: A) => S} reduce
 * @param {S} initial
 * @returns {{getState: () => S, dispatch: (action: A) => void, subscribe: (listener: (state: S, action: A) => void) => () => void}}
 */
export function createStore(reduce, initial) {
  let state = initial;
  /** @type {Set<(state: S, action: A) => void>} */
  const listeners = new Set();
  return {
    getState: () => state,
    dispatch(action) {
      const next = reduce(state, action);
      if (next === state) {
        return;
      }
      state = next;
      for (const listener of [...listeners]) {
        listener(state, action);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
