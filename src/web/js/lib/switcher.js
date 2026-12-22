import { SWITCHER_MAX_ENTRIES } from '../constants.js';
import { groupByProject } from './projects.js';
import { listedSessions, serverProjects } from './selectors.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').SessionStatus} SessionStatus */
/**
 * @typedef {object} SwitcherEntry
 * @property {string} id
 * @property {string} title
 * @property {string} project label of its directory, as the sidebar names it
 * @property {SessionStatus|null} status null for a past session
 * @property {number} activity
 */

/**
 * Every project, whatever the sidebar filter: live sessions first, then past ones, newest first.
 * Each word of the query must appear in the title or the project name.
 * @param {AppState} state
 * @param {string} query
 * @returns {SwitcherEntry[]}
 */
export function switcherEntries(state, query) {
  const groups = groupByProject({
    sessions: listedSessions(state),
    past: state.past.items,
    known: serverProjects(state),
    filter: null,
  });
  const liveIds = new Set(state.sessions.map((session) => session.id));
  /** @type {SwitcherEntry[]} */
  const entries = groups.flatMap((group) => [
    ...group.live.map((session) => ({
      id: session.id,
      title: session.title,
      project: group.label,
      status: session.status,
      activity: session.lastActivityAt,
    })),
    ...group.past
      .filter((item) => !liveIds.has(item.id))
      .map((item) => ({
        id: item.id,
        title: item.title,
        project: group.label,
        status: null,
        activity: item.lastModified,
      })),
  ]);
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '');
  return entries
    .filter((entry) => {
      const haystack = `${entry.title} ${entry.project}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort(
      (a, b) => Number(a.status === null) - Number(b.status === null) || b.activity - a.activity,
    )
    .slice(0, SWITCHER_MAX_ENTRIES);
}
