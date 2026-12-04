import { modelLabel } from './models.js';
import { groupByProject, knownProjects, startDirectory } from './projects.js';

/** @typedef {import('./store.js').AppState} AppState */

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
 * @param {{id: string}[]} sessions live sessions
 * @param {number|undefined} historyRevision grows whenever any client archives or deletes a past session
 * @returns {string} differs whenever the past list may have changed under the client
 */
export function pastListKey(sessions, historyRevision) {
  return `${historyRevision}:${sessions.map((session) => session.id).join()}`;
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
    state.sessions.find((session) => session.id === route.id)?.cwd ??
    state.past.items.find((item) => item.id === route.id)?.cwd ??
    (entry && 'order' in entry ? entry.cwd : null)
  );
}

/**
 * @param {AppState} state
 * @returns {import('./projects.js').ProjectGroup[]} what the sidebar lists, in the order it lists it
 */
export function sidebarGroups(state) {
  return groupByProject({
    sessions: state.sessions,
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
    sessions: state.sessions,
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
  return (
    state.draftCwd ??
    startDirectory({
      current: openCwd(state),
      last: state.lastCwd,
      fallback: info?.favorites?.[0]?.path ?? info?.defaultCwd ?? '',
      known: knownDirectories(state),
    })
  );
}

/**
 * @param {AppState} state
 * @param {import('../../../protocol.js').SessionSummary} session
 * @returns {string|null} the name the model selector of the session shows
 */
export function modelName(state, session) {
  return session.model === null ? null : modelLabel(state.models[session.id] ?? [], session.model);
}
