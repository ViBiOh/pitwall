/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */
/** @typedef {{cwd: string, label: string}} ProjectOption */
/** @typedef {ProjectOption & {live: SessionSummary[], past: PastSession[], activity: number}} ProjectGroup */
/** @typedef {Exclude<import('../../../protocol.js').SessionStatus, 'idle'> | 'unread'} DotKind */

export const FOLDED_KEY = 'pitwall.folded';

/** @type {DotKind[]} most urgent first */
const DOT_ORDER = ['awaiting', 'failed', 'running', 'background', 'unread'];

/**
 * @param {string} cwd
 * @returns {string[]}
 */
function segmentsOf(cwd) {
  return cwd.split('/').filter((segment) => segment !== '');
}

/**
 * @param {string} cwd
 * @returns {string}
 */
export function projectName(cwd) {
  return segmentsOf(cwd).at(-1) ?? '/';
}

/**
 * Basenames, extended with parent directories only where two projects would read the same.
 * @param {string[]} cwds
 * @returns {Map<string, string>}
 */
export function projectLabels(cwds) {
  const parts = new Map([...new Set(cwds)].map((cwd) => [cwd, segmentsOf(cwd)]));
  const depths = new Map([...parts.keys()].map((cwd) => [cwd, 1]));
  /** @param {string} cwd */
  const labelOf = (cwd) => {
    const segments = /** @type {string[]} */ (parts.get(cwd));
    return segments.length === 0 ? '/' : segments.slice(-(depths.get(cwd) ?? 1)).join('/');
  };

  let widened = true;
  while (widened) {
    widened = false;
    /** @type {Map<string, string[]>} */
    const byLabel = new Map();
    for (const cwd of parts.keys()) {
      byLabel.set(labelOf(cwd), [...(byLabel.get(labelOf(cwd)) ?? []), cwd]);
    }
    for (const clash of byLabel.values()) {
      for (const cwd of clash.length > 1 ? clash : []) {
        const depth = depths.get(cwd) ?? 1;
        if (depth < /** @type {string[]} */ (parts.get(cwd)).length) {
          depths.set(cwd, depth + 1);
          widened = true;
        }
      }
    }
  }
  return new Map([...parts.keys()].map((cwd) => [cwd, labelOf(cwd)]));
}

/**
 * @param {object} input
 * @param {SessionSummary[]} input.sessions
 * @param {PastSession[]} input.past
 * @param {string[]} input.known directories the server lists, with no session loaded here
 * @returns {string[]} every project directory the sidebar can show, most recently active first
 */
export function knownProjects({ sessions, past, known }) {
  const live = [...sessions].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return [
    ...new Set([...live.map((session) => session.cwd), ...known, ...past.map((item) => item.cwd)]),
  ];
}

/**
 * @param {object} input
 * @param {SessionSummary[]} input.sessions
 * @param {PastSession[]} input.past
 * @param {string[]} input.known
 * @returns {ProjectOption[]} alphabetical, for a select
 */
export function projectOptions({ sessions, past, known }) {
  const cwds = knownProjects({ sessions, past, known });
  const labels = projectLabels(cwds);
  return cwds
    .map((cwd) => ({ cwd, label: labels.get(cwd) ?? cwd }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * @param {object} input
 * @param {SessionSummary[]} input.sessions
 * @param {PastSession[]} input.past
 * @param {string[]} input.known
 * @param {string|null} input.filter a project directory, or null for all of them
 * @returns {ProjectGroup[]} newest activity first, ties by label; live sessions by the end of their last turn, newest first
 */
export function groupByProject({ sessions, past, known, filter }) {
  const labels = projectLabels(knownProjects({ sessions, past, known }));
  /** @type {Map<string, ProjectGroup>} */
  const groups = new Map();
  /** @param {string} cwd */
  const groupOf = (cwd) => {
    let group = groups.get(cwd);
    if (!group) {
      group = { cwd, label: labels.get(cwd) ?? cwd, live: [], past: [], activity: 0 };
      groups.set(cwd, group);
    }
    return group;
  };
  for (const session of sessions) {
    const group = groupOf(session.cwd);
    group.live.push(session);
    group.activity = Math.max(group.activity, session.lastActivityAt);
  }
  for (const item of past) {
    const group = groupOf(item.cwd);
    group.past.push(item);
    group.activity = Math.max(group.activity, item.lastModified);
  }
  for (const group of groups.values()) {
    group.live.sort((a, b) => b.lastTurnEndAt - a.lastTurnEndAt);
  }
  return [...groups.values()]
    .filter((group) => filter === null || group.cwd === filter)
    .sort((a, b) => b.activity - a.activity || a.label.localeCompare(b.label));
}

/**
 * @param {SessionSummary} session
 * @param {boolean} unread
 * @returns {DotKind|null}
 */
export function dotKind(session, unread) {
  if (session.status === 'idle') {
    return unread ? 'unread' : null;
  }
  return session.status;
}

/**
 * @param {SessionSummary[]} sessions
 * @param {string[]} attention the unread sessions
 * @returns {{kind: DotKind, count: number}[]} most urgent first
 */
export function foldedStatus(sessions, attention) {
  /** @type {Map<DotKind, number>} */
  const counts = new Map();
  for (const session of sessions) {
    const kind = dotKind(session, attention.includes(session.id));
    if (kind !== null) {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  }
  return DOT_ORDER.flatMap((kind) => {
    const count = counts.get(kind);
    return count === undefined ? [] : [{ kind, count }];
  });
}

/**
 * A value written by an older page or by hand reads as nothing folded.
 * @param {string|null} raw
 * @returns {string[]}
 */
export function parseFolded(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  return Array.isArray(parsed) ? parsed.filter((cwd) => typeof cwd === 'string') : [];
}

/**
 * @param {string[]} folded
 * @param {SessionSummary[]} before
 * @param {SessionSummary[]} after
 * @returns {string[]} folded without the projects where a session started waiting for a decision
 */
export function unfoldAwaiting(folded, before, after) {
  const awaited = new Set(
    before.filter((session) => session.status === 'awaiting').map((session) => session.id),
  );
  const unfolded = new Set(
    after
      .filter((session) => session.status === 'awaiting' && !awaited.has(session.id))
      .map((session) => session.cwd),
  );
  return folded.some((cwd) => unfolded.has(cwd))
    ? folded.filter((cwd) => !unfolded.has(cwd))
    : folded;
}

/**
 * @param {object} input
 * @param {string|null} input.current directory of the session on screen
 * @param {string|null} input.last directory of the session created last
 * @param {string} input.fallback the server default
 * @param {string[]} input.known directories that still exist as far as the client can tell
 * @returns {string}
 */
export function startDirectory({ current, last, fallback, known }) {
  if (current !== null) {
    return current;
  }
  return last !== null && (last === fallback || known.includes(last)) ? last : fallback;
}
