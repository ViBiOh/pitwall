import { METER_WARN_PERCENT } from '../constants.js';
import { resumeCommand } from './format.js';
import { modelLabel } from './models.js';
import { groupByProject, knownProjects, startDirectory } from './projects.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').McpServerView} McpServerView */
/** @typedef {import('../../../protocol.js').HarnessInfo} HarnessInfo */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {'dialog'|'activity'|'picker'|'switcher'|'help'|import('./state.js').Popover|'drawer'} Overlay */

const MODAL_OVERLAYS = new Set(['dialog', 'picker', 'switcher', 'help']);

/**
 * @param {AppState} state
 * @param {boolean} activityFocused the activity panel holds the focus, which the store does not know
 * @returns {Overlay[]} what is open, the one Escape closes first at the front
 */
export function openOverlays(state, activityFocused) {
  const { ui } = state;
  /** @type {[boolean, Overlay][]} */
  const candidates = [
    [ui.dialog !== null, 'dialog'],
    [activityFocused, 'activity'],
    [ui.pickerOpen, 'picker'],
    [ui.switcherOpen, 'switcher'],
    [ui.helpOpen, 'help'],
    [ui.popover !== null && popoverAvailable(state, ui.popover), ui.popover ?? 'tasks'],
    [ui.drawerOpen, 'drawer'],
  ];
  return candidates.filter(([open]) => open).map(([, name]) => name);
}

/**
 * @param {AppState} state
 * @returns {boolean} the session on screen is live, not one that failed to start
 */
export function isLive(state) {
  const summary = openSummary(state);
  return summary !== undefined && summary.status !== 'failed';
}

/**
 * @param {AppState} state
 * @param {string} sessionId
 * @returns {boolean} the server runs the session
 */
export function isLiveId(state, sessionId) {
  return state.sessions.some((session) => session.id === sessionId);
}

/**
 * @param {AppState} state
 * @returns {McpServerView[]} the servers of the live session on screen
 */
export function mcpServers(state) {
  const openId = openSessionId(state);
  return openId !== null && isLive(state) ? (state.mcp[openId] ?? []) : [];
}

/**
 * @param {AppState} state
 * @returns {import('../../../protocol.js').ContextUsage|null} the context of the live session on screen
 */
export function contextUsage(state) {
  return isLive(state) ? (openSummary(state)?.context ?? null) : null;
}

/**
 * @param {AppState} state
 * @returns {boolean} the context of the session on screen is filling up, the session cannot compact
 * itself, and its harness takes the compact command
 */
export function offersCompact(state) {
  const usage = contextUsage(state);
  return (
    usage !== null &&
    !usage.autoCompact &&
    usage.percentage >= METER_WARN_PERCENT &&
    harnessOf(state, openSummary(state))?.compact !== false
  );
}

/**
 * @param {AppState} state
 * @returns {string|null} the harness id of the past session on screen, when the client knows it
 */
function pastHarness(state) {
  const openId = openSessionId(state);
  if (openId === null) {
    return null;
  }
  const entry = state.history[openId];
  return openPast(state)?.harness ?? (isTranscript(entry) ? entry.harness : null);
}

/**
 * @param {AppState} state
 * @returns {boolean} the server offers several harnesses, so each new session asks for one
 */
export function offersHarnesses(state) {
  return (state.info?.harnesses.length ?? 0) > 1;
}

/**
 * @param {AppState} state
 * @param {{harness: string}|undefined} summary undefined for the past session on screen
 * @returns {HarnessInfo|null} null before the server info arrives, while the harness of a past
 * session is unknown, or for a harness the server does not list
 */
export function harnessOf(state, summary) {
  const harnessId = summary === undefined ? pastHarness(state) : summary.harness;
  return state.info?.harnesses.find((harness) => harness.id === harnessId) ?? null;
}

/**
 * A harness the client cannot look up offers every capability, as the capabilities only ever turn
 * something off.
 * @param {AppState} state
 * @param {SessionSummary|undefined} summary undefined for the past session on screen
 * @returns {boolean} the session takes permission modes
 */
export function offersModes(state, summary) {
  return harnessOf(state, summary)?.modes !== false;
}

/**
 * @param {AppState} state
 * @param {SessionSummary|undefined} summary undefined for the past session on screen
 * @returns {boolean} the MCP servers of the session can be switched on and off
 */
export function offersMcpToggle(state, summary) {
  return harnessOf(state, summary)?.mcpToggle !== false;
}

/**
 * @param {AppState} state
 * @param {{harness: string}|undefined} summary a live or past session, undefined for the past session on screen
 * @returns {string|null} the harness label to show on it, null when the server offers one harness
 * or the harness of the session is unknown; a harness the server does not list shows its id
 */
export function shownHarness(state, summary) {
  const harnessId = summary === undefined ? pastHarness(state) : summary.harness;
  if (!offersHarnesses(state) || harnessId === null) {
    return null;
  }
  return harnessOf(state, summary)?.label ?? harnessId;
}

/**
 * @param {AppState} state
 * @param {SessionSummary|undefined} summary
 * @returns {string|null} the program that starts the agent in a terminal, null when unknown
 */
export function agentCommand(state, summary) {
  return harnessOf(state, summary)?.resumeCommand.split(' ')[0] ?? null;
}

/**
 * @param {AppState} state
 * @param {SessionSummary|undefined} summary
 * @returns {string} what the UI calls the agent the session runs on
 */
export function agentLabel(state, summary) {
  return harnessOf(state, summary)?.label ?? 'the agent';
}

/**
 * @param {AppState} state
 * @param {SessionSummary|undefined} summary undefined for the past session on screen
 * @returns {boolean} a copy of the session can be cut at one of its messages
 */
export function canFork(state, summary) {
  return harnessOf(state, summary)?.fork === true;
}

/**
 * @param {AppState} state
 * @returns {string} the command that resumes the session on screen in a terminal, empty when none
 */
export function terminalCommand(state) {
  const openId = openSessionId(state);
  if (openId === null) {
    return '';
  }
  const cwd = openCwd(state);
  const summary = openSummary(state);
  const harness = harnessOf(state, summary);
  if (cwd === null || summary?.started === false || harness === null) {
    return '';
  }
  return resumeCommand(cwd, summary?.sdkSessionId ?? openId, harness.resumeCommand) ?? '';
}

/**
 * @param {AppState} state
 * @param {import('./state.js').Popover} name
 * @returns {boolean} the popover is the one open and its panel exists
 */
export function popoverShown(state, name) {
  return state.ui.popover === name && popoverAvailable(state, name);
}

/**
 * @param {AppState} state
 * @param {import('./state.js').Popover} name
 * @returns {boolean} the header has a panel to show for it
 */
function popoverAvailable(state, name) {
  switch (name) {
    case 'tasks':
      return (openSummary(state)?.backgroundTasks ?? 0) > 0;
    case 'mcp':
      return mcpServers(state).length > 0;
    case 'terminal':
      return terminalCommand(state) !== '';
    case 'compact':
      return offersCompact(state);
  }
}

/**
 * @param {Overlay[]} overlays
 * @returns {boolean} one of them covers the page and makes it inert
 */
export function hasModal(overlays) {
  return overlays.some((name) => MODAL_OVERLAYS.has(name));
}

/**
 * @param {AppState} state
 * @returns {import('../../../protocol.js').SessionSummary|undefined} the live session on screen
 */
export function openSummary(state) {
  const openId = openSessionId(state);
  return openId === null ? undefined : state.sessions.find((session) => session.id === openId);
}

/**
 * @param {AppState} state
 * @returns {{id: string, title: string, cwd: string, live: boolean}|null} the session on screen, when the client knows its title
 */
export function openSubject(state) {
  const live = openSummary(state);
  if (live !== undefined) {
    return { id: live.id, title: live.title, cwd: live.cwd, live: true };
  }
  const past = openPast(state);
  return past === undefined ? null : { id: past.id, title: past.title, cwd: past.cwd, live: false };
}

/**
 * @param {AppState} state
 * @returns {import('../../../protocol.js').PastSession|undefined} the listed past session on screen
 */
export function openPast(state) {
  const openId = openSessionId(state);
  return openId === null ? undefined : state.past.items.find((item) => item.id === openId);
}

/**
 * @param {import('./state.js').HistoryEntry|undefined} entry
 * @returns {entry is import('./transcript.js').Transcript} the history entry holds a loaded transcript
 */
export function isTranscript(entry) {
  return entry !== undefined && 'order' in entry;
}

/**
 * @param {{status: string}|undefined} summary
 * @returns {boolean} a turn is in flight
 */
export function isBusy(summary) {
  return summary?.status === 'running' || summary?.status === 'awaiting';
}

/**
 * @param {import('../../../protocol.js').SessionSummary|undefined} summary
 * @returns {string|null} the newest message the running turn can give way to: what waits with it goes along
 */
export function sendableNow(summary) {
  return summary?.waiting.findLast((message) => message.canSendNow)?.uuid ?? null;
}

/**
 * @param {AppState} state
 * @param {string} sessionId
 * @returns {{source: 'live'|'history', transcript: import('./transcript.js').Transcript}|null}
 *   what the transcript view shows
 */
export function shownTranscript(state, sessionId) {
  const live = state.live[sessionId];
  const past = state.history[sessionId];
  const hasPast = isTranscript(past);
  // A session that ended keeps its live transcript only until the history load replaces it.
  if (live && (isLiveId(state, sessionId) || !hasPast)) {
    return { source: 'live', transcript: live };
  }
  if (hasPast) {
    return { source: 'history', transcript: past };
  }
  return null;
}

/**
 * @param {AppState} state
 * @returns {number} most sessions one cleanup acts on, infinite until the server has said
 */
export function cleanupCap(state) {
  return state.info?.limits.cleanupMaxSessions ?? Infinity;
}

/**
 * @param {AppState} state
 * @returns {string|null} working directory of the session on screen, when it is known
 */
export function openCwd(state) {
  const openId = openSessionId(state);
  if (openId === null) {
    return null;
  }
  const entry = state.history[openId];
  return (
    openSummary(state)?.cwd ?? openPast(state)?.cwd ?? (isTranscript(entry) ? entry.cwd : null)
  );
}

/**
 * A session nothing was sent to stays out of the lists: leaving it closes it.
 * @param {AppState} state
 * @returns {import('../../../protocol.js').SessionSummary[]}
 */
export function listedSessions(state) {
  return state.sessions.filter((session) => session.started);
}

/**
 * @param {AppState} state
 * @returns {import('./projects.js').ProjectGroup[]} what the sidebar lists, in the order it lists it
 */
export function sidebarGroups(state) {
  return groupByProject({
    sessions: listedSessions(state),
    past: state.past.items,
    known: serverProjects(state),
    filter: state.projectFilter,
  });
}

/**
 * @param {AppState} state
 * @returns {string[]} session ids top to bottom as the sidebar shows them: each project's live sessions, then its past ones
 */
export function sidebarOrder(state) {
  return sidebarGroups(state).flatMap((group) => [
    ...group.live.map((session) => session.id),
    ...group.past.map((item) => item.id),
  ]);
}

/**
 * @param {AppState} state
 * @returns {string[]} directories the server knows of, favorites first, sessions or not
 */
export function serverProjects(state) {
  return [...new Set([...favoritePaths(state), ...(state.info?.projects ?? [])])];
}

/**
 * @param {AppState} state
 * @returns {string[]}
 */
function favoritePaths(state) {
  return (state.info?.favorites ?? []).map((favorite) => favorite.path);
}

/**
 * @param {AppState} state
 * @returns {string[]} directories worth offering: favorites, the server default, then projects
 */
export function knownDirectories(state) {
  const { info } = state;
  const projects = knownProjects({
    sessions: listedSessions(state),
    past: state.past.items,
    known: info?.projects ?? [],
  });
  return [...new Set([...favoritePaths(state), ...(info ? [info.defaultCwd] : []), ...projects])];
}

/**
 * @param {AppState} state
 * @returns {string} directory the next new session will use
 */
export function newSessionCwd(state) {
  const { info } = state;
  return startDirectory({
    current: openCwd(state),
    last: state.lastCwd,
    fallback: info?.favorites?.[0]?.path ?? info?.defaultCwd ?? '',
    known: knownDirectories(state),
  });
}

/**
 * @param {AppState} state
 * @param {import('../../../protocol.js').SessionSummary} session
 * @returns {string|null} the name the model selector of the session shows
 */
export function modelName(state, session) {
  return session.model === null ? null : modelLabel(state.models[session.id] ?? [], session.model);
}

/**
 * @param {AppState} state
 * @returns {string|null} the session on screen
 */
export function openSessionId(state) {
  const { route } = state;
  return route.view === 'session' ? route.id : null;
}
