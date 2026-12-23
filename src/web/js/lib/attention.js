import { revealInvisible } from './format.js';

/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {{sessionId: string, kind: 'permission'|'done'|'failed', title: string, body: string}} Attention */

/**
 * @param {SessionSummary[]|null} previous
 * @param {SessionSummary[]} next
 * @param {(session: SessionSummary) => string} agentOf what the UI calls the agent of a session
 * @returns {Attention[]}
 */
export function diffSummaries(previous, next, agentOf) {
  if (previous === null) {
    return [];
  }
  const before = new Map(previous.map((session) => [session.id, session]));
  /** @type {Attention[]} */
  const found = [];
  for (const session of next) {
    const old = before.get(session.id);
    if (!old) {
      continue;
    }
    if (session.pending > old.pending) {
      found.push({
        sessionId: session.id,
        kind: 'permission',
        title: `${agentOf(session)} needs your approval`,
        body: revealInvisible(session.attention ?? 'A request is waiting'),
      });
    }
    if (
      session.turns > old.turns &&
      (session.status === 'idle' || session.status === 'background')
    ) {
      found.push({
        sessionId: session.id,
        kind: 'done',
        title: `${agentOf(session)} finished`,
        body: revealInvisible(session.title),
      });
    }
    if (session.status === 'failed' && old.status !== 'failed') {
      found.push({
        sessionId: session.id,
        kind: 'failed',
        title: 'Session failed',
        body: revealInvisible(session.error ?? session.title),
      });
    }
  }
  return found;
}

/**
 * @param {{attention: string[], sessions: SessionSummary[]}} state
 * @param {string} sessionId
 * @param {string|undefined} kind
 * @returns {boolean} whether the notice of the session still has a cause: an approval only while
 * one is pending, anything else until the session is seen
 */
export function stillNeedsNotice({ attention, sessions }, sessionId, kind) {
  if (!attention.includes(sessionId)) {
    return false;
  }
  const pending = sessions.find((session) => session.id === sessionId)?.pending ?? 0;
  return kind !== 'permission' || pending > 0;
}
