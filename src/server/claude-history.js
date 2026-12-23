import { CLAUDE_HARNESS } from './constants.js';
import { errorMessage } from './errors.js';
import { removeLeftovers } from './leftovers.js';
import { createNormalizer, inlineImages } from './normalize.js';

/** @typedef {import('./sdk.js').Agent} Agent */
/** @typedef {import('./harness.js').HistorySource} HistorySource */
/** @typedef {import('./harness.js').SessionRow} SessionRow */
/** @typedef {Awaited<ReturnType<Agent['listSessions']>>[number]} SessionInfo */
/** @typedef {Awaited<ReturnType<Agent['getSessionMessages']>>[number]} SessionMessage */

/**
 * @param {SessionInfo} info
 * @returns {SessionRow}
 */
const toRow = (info) => ({
  sessionId: info.sessionId,
  harness: CLAUDE_HARNESS,
  cwd: info.cwd || null,
  title: info.customTitle || info.summary || info.firstPrompt || '',
  lastModified: info.lastModified,
  createdAt: info.createdAt ?? null,
  gitBranch: info.gitBranch ?? null,
  archived: info.archived === true,
});

/**
 * The transcripts Claude Code keeps, all read and changed through the SDK.
 * @param {object} deps
 * @param {Agent} deps.agent
 * @param {string} deps.projectsDir where Claude Code keeps its transcripts
 * @param {import('./log.js').Logger} deps.log
 * @returns {HistorySource}
 */
export function createClaudeHistory({ agent, projectsDir, log }) {
  return {
    harness: CLAUDE_HARNESS,

    async list({ dir, limit }) {
      const scope = dir === undefined ? {} : { dir, includeWorktrees: false };
      return (await agent.listSessions({ ...scope, limit, offset: 0 })).map(toRow);
    },

    async info(sessionId, dir) {
      const info = await (dir === undefined
        ? agent.getSessionInfo(sessionId)
        : agent.getSessionInfo(sessionId, { dir }));
      return info ? toRow(info) : undefined;
    },

    read: (sessionId, dir) => agent.getSessionMessages(sessionId, { dir }),

    outputs(messages) {
      const normalizer = createNormalizer({ mode: 'history' });
      return /** @type {SessionMessage[]} */ (messages).flatMap((message) =>
        message.type === 'system'
          ? []
          : // Whole, as it carries fields SessionMessage does not declare, which tell a typed
            // prompt from a message the SDK injected
            normalizer.push(/** @type {import('./normalize.js').ApiMessage} */ (message)),
      );
    },

    image(messages, uuid, index) {
      const message = /** @type {SessionMessage[]} */ (messages).find(
        (entry) => entry.type === 'user' && entry.uuid === uuid,
      );
      return message ? inlineImages(message.message)[index] : undefined;
    },

    archive: (sessionId, dir, archived) =>
      archived
        ? agent.archiveSession(sessionId, { dir })
        : agent.unarchiveSession(sessionId, { dir }),

    async remove(sessionId, dir) {
      try {
        await agent.deleteSession(sessionId, { dir });
      } catch (err) {
        if (await agent.getSessionInfo(sessionId, { dir })) {
          throw err;
        }
        try {
          const removed = await removeLeftovers(projectsDir, sessionId);
          log.warn(
            `deleted session ${sessionId}, but Claude Code could not remove all of it (${errorMessage(err)}); removed ${removed.length} leftover ${removed.length === 1 ? 'directory' : 'directories'}`,
          );
        } catch (leftoversErr) {
          log.warn(
            `deleted session ${sessionId}, but Claude Code could not remove all of it (${errorMessage(err)}) and the leftovers stay (${errorMessage(leftoversErr)})`,
          );
        }
      }
    },

    rename: (sessionId, title, dir) => agent.renameSession(sessionId, title, { dir }),

    async fork(sessionId, dir, upToMessageId) {
      const forked = await agent.forkSession(sessionId, { dir, upToMessageId });
      return forked.sessionId;
    },
  };
}
