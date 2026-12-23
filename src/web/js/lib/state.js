import { SIDEBAR_DEFAULT_WIDTH } from '../constants.js';

export const POPOVERS = /** @type {const} */ (['tasks', 'mcp', 'terminal', 'compact']);
/** @typedef {(typeof POPOVERS)[number]} Popover */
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
/** @typedef {import('../../../protocol.js').Skill} Skill */
/** @typedef {import('../../../protocol.js').TraceEntry} TraceEntry */
/** @typedef {import('../../../protocol.js').PlanQuota} PlanQuota */
/** @typedef {import('./transcript.js').Transcript} Transcript */
/** @typedef {Transcript|{error: string}|{loading: true}} HistoryEntry */
/** @typedef {{view: 'home'} | {view: 'session', id: string}} Route */
/** @typedef {{kind: 'delete', id: string, title: string, cwd: string} | {kind: 'cleanup', cwd: string|null} | {kind: 'image', sessionId: string, uuid: string, index: number, label: string}} Dialog */
/** @typedef {import('../net/stream.js').StreamState} Connection */
/** @typedef {'drawer'|'help'|'picker'|'switcher'|'activity'} OpenFlag */

/**
 * @typedef {object} UiState
 * @property {boolean} drawerOpen
 * @property {boolean} helpOpen
 * @property {boolean} pickerOpen
 * @property {boolean} switcherOpen
 * @property {boolean} activityOpen
 * @property {Popover|null} popover
 * @property {Dialog|null} dialog
 * @property {string|null} toast
 * @property {string|null} undoId the session the toast offers to unarchive
 * @property {string|null} forceId the session the toast offers to archive anyway
 * @property {string|null} renameId the session whose title is being edited
 * @property {{reply: string, count: number}|null} wake the answer of a theme to a prompt that called its wake word, count tells two calls in a row apart
 */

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
 * @property {PlanQuota|null} quota  plan limits of the account, from the last sessions frame
 * @property {{items: PastSession[], hasMore: boolean, nextOffset: number, loading: boolean}} past
 * @property {Route} route
 * @property {Record<string, Transcript>} live
 * @property {string|null} replayed the session whose history the open stream has finished replaying
 * @property {Record<string, BackgroundTask[]>} tasks live background tasks of the sessions with any
 * @property {Record<string, McpServerView[]>} mcp MCP servers of the sessions the stream has reported on
 * @property {Record<string, ModelOption[]>} models models the agent offers, for the sessions whose list arrived
 * @property {Record<string, Skill[]>} skills skills of the live sessions, as last read from the server
 * @property {{sessionId: string|null, entries: TraceEntry[]}} trace activity of the session the stream follows, empty unless the panel is open
 * @property {Record<string, HistoryEntry>} history
 * @property {Record<string, string>} lastEventIds
 * @property {Record<string, string>} drafts
 * @property {PermissionMode|null} draftMode mode for the next session, null before the server info arrives
 * @property {string|null} lastCwd       directory of the session created last
 * @property {string|null} projectFilter sidebar filter, null for every project
 * @property {boolean} showArchived     list archived past sessions too
 * @property {string[]} attention
 * @property {'off'|'on'|'denied'|'unsupported'} notify
 * @property {string} theme   the id of a theme, which the server may not have
 * @property {string[]} folded  the project directories folded in the sidebar
 * @property {number} sidebarWidth  in pixels
 * @property {UiState} ui
 */

/**
 * Naming: an action is `<domain>/<verb>`. `stream/*` is only for what the server sends through the
 * stream frames; the local changes of the same data have their own domain. A plain setter of one
 * field is `<field>/changed` and carries the new value as `value`, an action about one session
 * carries `sessionId`. A few setters keep a shorter or older noun than their field:
 * `cwd/changed` sets `lastCwd`, `mode/changed` `draftMode`, `filter/changed` `projectFilter`,
 * `archived/changed` `showArchived`, `name/restored` `lastName`, and `ui/popover`, `ui/rename` and
 * `ui/dialog` set the field of `ui` of the same noun.
 * @typedef {{type: 'boot/login', error: string|null}
 *   | {type: 'app/reset', error: string|null}
 *   | {type: 'boot/ready'}
 *   | {type: 'info/loaded', info: ServerInfo, preferredMode: string|null}
 *   | {type: 'info/refreshed', info: ServerInfo}
 *   | {type: 'name/restored', value: string|null}
 *   | {type: 'connection/changed', value: Connection}
 *   | {type: 'stream/hello', bootId: string, protocol: number, version: string}
 *   | {type: 'stream/sessions', sessions: SessionSummary[], quota?: PlanQuota|null}
 *   | {type: 'stream/reset', sessionId: string, data: ResetData}
 *   | {type: 'stream/events', sessionId: string, entries: {event: SessionEvent, frameId: string}[]}
 *   | {type: 'stream/progress', sessionId: string, data: ProgressData}
 *   | {type: 'stream/tasks', sessionId: string, tasks: BackgroundTask[]}
 *   | {type: 'stream/replayed', sessionId: string}
 *   | {type: 'stream/mcp', sessionId: string, servers: McpServerView[]}
 *   | {type: 'stream/models', sessionId: string, models: ModelOption[]}
 *   | {type: 'stream/trace', sessionId: string, entries: TraceEntry[]}
 *   | {type: 'stream/gone', sessionId: string}
 *   | {type: 'session/adopted', session: SessionSummary}
 *   | {type: 'session/dropped', sessionId: string}
 *   | {type: 'mcp/loaded', sessionId: string, servers: McpServerView[]}
 *   | {type: 'skills/loaded', sessionId: string, skills: Skill[]}
 *   | {type: 'route/changed', value: Route}
 *   | {type: 'past/loading'}
 *   | {type: 'past/failed'}
 *   | {type: 'past/loaded', cwd: string|null, archived: boolean, items: PastSession[], hasMore: boolean, nextOffset: number, append: boolean}
 *   | {type: 'history/loading', sessionId: string}
 *   | {type: 'history/loaded', sessionId: string, value: Transcript|{error: string}}
 *   | {type: 'history/invalidated', sessionId: string}
 *   | {type: 'draft/changed', key: string, text: string}
 *   | {type: 'draft/restored', drafts: Record<string, string>}
 *   | {type: 'draft/dropped', keys: string[]}
 *   | {type: 'draft/moved', from: string, to: string}
 *   | {type: 'mode/changed', value: PermissionMode}
 *   | {type: 'cwd/changed', value: string|null}
 *   | {type: 'filter/changed', value: string|null}
 *   | {type: 'archived/changed', value: boolean}
 *   | {type: 'attention/added', ids: string[]}
 *   | {type: 'attention/cleared', sessionId: string}
 *   | {type: 'notify/changed', value: AppState['notify']}
 *   | {type: 'theme/changed', value: AppState['theme']}
 *   | {type: 'folded/changed', value: string[]}
 *   | {type: 'sidebarWidth/changed', value: number}
 *   | {type: 'ui/open', name: OpenFlag, open: boolean}
 *   | {type: 'ui/popover', value: Popover|null}
 *   | {type: 'ui/rename', sessionId: string|null}
 *   | {type: 'ui/dialog', value: Dialog|null}
 *   | {type: 'ui/toast', message: string|null, undoId?: string, forceId?: string}
 *   | {type: 'ui/wake', reply: string|null}} Action
 * ui/wake: a null reply ends the wake, an empty string is a reply with nothing to say, which
 * still counts as a call.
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
  quota: null,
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
  lastCwd: null,
  projectFilter: null,
  showArchived: false,
  attention: [],
  notify: 'off',
  theme: 'default',
  folded: [],
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  ui: {
    drawerOpen: false,
    helpOpen: false,
    pickerOpen: false,
    switcherOpen: false,
    activityOpen: false,
    popover: null,
    dialog: null,
    toast: null,
    undoId: null,
    forceId: null,
    renameId: null,
    wake: null,
  },
};

/** The fields a sign out keeps: the ones persisted in the browser. Add a new persisted field here. */
export const KEPT_ON_RESET = /** @type {const} */ ([
  'lastName',
  'drafts',
  'theme',
  'folded',
  'sidebarWidth',
]);

/** The per session maps fed by the stream, which follow the live sessions. */
const SESSION_MAPS = /** @type {const} */ ([
  'live',
  'tasks',
  'mcp',
  'models',
  'skills',
  'lastEventIds',
]);

/**
 * @template T
 * @param {Record<string, T>} record
 * @param {string} key
 * @returns {Record<string, T>}
 */
export function without(record, key) {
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
 * @param {AppState} state
 * @param {(record: Record<string, unknown>) => Record<string, unknown>} change
 * @returns {Pick<AppState, (typeof SESSION_MAPS)[number]>}
 */
function mapSessionMaps(state, change) {
  return /** @type {Pick<AppState, (typeof SESSION_MAPS)[number]>} */ (
    Object.fromEntries(SESSION_MAPS.map((key) => [key, change(state[key])]))
  );
}

/**
 * @param {AppState} state
 * @returns {AppState} no stream data of any session, the cached history stays
 */
export function dropAll(state) {
  return { ...state, ...mapSessionMaps(state, () => ({})), trace: initialState.trace };
}

/**
 * @param {AppState} state
 * @param {Set<string>} ids
 * @returns {AppState} only the stream data of these sessions
 */
export function keepSessions(state, ids) {
  return { ...state, ...mapSessionMaps(state, (record) => onlyIds(record, ids)) };
}

/**
 * The cached history goes too: once a session is gone, its transcript on disk has moved on from
 * any copy fetched while it ran. A new server boot or a sessions frame keep it, as past sessions
 * have no stream data to go stale.
 * @param {AppState} state
 * @param {string} sessionId
 * @returns {AppState}
 */
export function dropSession(state, sessionId) {
  return {
    ...state,
    ...mapSessionMaps(state, (record) => without(record, sessionId)),
    trace: state.trace.sessionId === sessionId ? initialState.trace : state.trace,
    history: without(state.history, sessionId),
  };
}
