import { revealInvisible } from './format.js';

/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {{sessionId: string, kind: 'permission'|'done'|'failed', title: string, body: string}} Attention */

/**
 * @param {SessionSummary[]|null} previous
 * @param {SessionSummary[]} next
 * @returns {Attention[]}
 */
export function diffSummaries(previous, next) {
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
        title: 'Claude needs your approval',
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
        title: 'Claude finished',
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
