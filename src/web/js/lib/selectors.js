import { CONTEXT_WARN_PERCENT } from '../constants.js';
import { resumeCommand } from './format.js';
import { modelLabel } from './models.js';
import { groupByProject, knownProjects, startDirectory } from './projects.js';

/** @typedef {import('./store.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').McpServerView} McpServerView */
/** @typedef {'dialog'|'activity'|'picker'|'switcher'|'help'|import('./store.js').Popover|'drawer'} Overlay */

const MODAL_OVERLAYS = new Set(['dialog', 'picker', 'switcher', 'help']);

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
 * @returns {McpServerView[]} the servers of the live session on screen
 */
export function mcpServers(state) {
  const { route } = state;
  return route.view === 'session' && isLive(state) ? (state.mcp[route.id] ?? []) : [];
}

/**
 * @param {AppState} state
 * @returns {import('../../../protocol.js').ContextUsage|null} the context of the live session on screen
 */
export function contextUsage(state) {
  return isLive(state) ? (openSummary(state)?.context ?? null) : null;
}

/**
 * @param {import('../../../protocol.js').ContextUsage|null} usage
 * @returns {boolean} the context is filling up and the session cannot compact itself
 */
export function offersCompact(usage) {
  return usage !== null && !usage.autoCompact && usage.percentage >= CONTEXT_WARN_PERCENT;
}

/**
 * @param {AppState} state
 * @returns {string} the command that resumes the session on screen in a terminal, empty when none
 */
export function terminalCommand(state) {
  const { route } = state;
  if (route.view !== 'session') {
    return '';
  }
  const cwd = openCwd(state);
  const summary = openSummary(state);
  if (cwd === null || summary?.started === false) {
    return '';
  }
  return resumeCommand(cwd, summary?.sdkSessionId ?? route.id) ?? '';
}

/**
 * @param {AppState} state
 * @param {import('./store.js').Popover} name
 * @returns {boolean} the header has a panel to show for it
 */
export function popoverAvailable(state, name) {
  switch (name) {
    case 'tasks':
      return (openSummary(state)?.backgroundTasks ?? 0) > 0;
    case 'mcp':
      return mcpServers(state).length > 0;
    case 'terminal':
      return terminalCommand(state) !== '';
    case 'compact':
      return offersCompact(contextUsage(state));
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
  const { route } = state;
  return route.view === 'session'
    ? state.sessions.find((session) => session.id === route.id)
    : undefined;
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
  const { route } = state;
  const past =
    route.view === 'session' ? state.past.items.find((item) => item.id === route.id) : undefined;
  return past === undefined ? null : { id: past.id, title: past.title, cwd: past.cwd, live: false };
}

/**
 * @param {{status: string}|undefined} summary
 * @returns {boolean} a turn is in flight
 */
export function isBusy(summary) {
  return summary?.status === 'running' || summary?.status === 'awaiting';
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
  const hasPast = past !== undefined && 'order' in past;
  // A session that ended keeps its live transcript only until the history load replaces it.
  if (live && (state.sessions.some((session) => session.id === sessionId) || !hasPast)) {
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
  const { route } = state;
  if (route.view !== 'session') {
    return null;
  }
  const entry = state.history[route.id];
  return (
    openSummary(state)?.cwd ??
    state.past.items.find((item) => item.id === route.id)?.cwd ??
    (entry && 'order' in entry ? entry.cwd : null)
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
 * @param {import('./store.js').Route} next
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
 * @param {import('./store.js').Route} next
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
  const { info } = state;
  return [
    ...new Set([
      ...(info?.favorites ?? []).map((favorite) => favorite.path),
      ...(info?.projects ?? []),
    ]),
  ];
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
  return [
    ...new Set([
      ...(info?.favorites ?? []).map((favorite) => favorite.path),
      ...(info ? [info.defaultCwd] : []),
      ...projects,
    ]),
  ];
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
