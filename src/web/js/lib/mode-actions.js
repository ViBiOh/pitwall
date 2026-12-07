/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */

/**
 * Only a pick made for the next session is remembered; changing a live session is just that session's business.
 * @param {object} deps
 * @param {(sessionId: string, mode: PermissionMode) => Promise<{permissionMode: PermissionMode}>} deps.applyToSession
 * @param {(mode: PermissionMode) => void} deps.remember stores the mode new sessions start in
 * @param {(err: unknown) => void} deps.fail
 */
export function createModeActions({ applyToSession, remember, fail }) {
  return {
    /**
     * @param {string} sessionId
     * @param {PermissionMode} mode
     * @returns {Promise<{permissionMode: PermissionMode}|null>} the mode now in effect, null when the change failed
     */
    async setMode(sessionId, mode) {
      try {
        return await applyToSession(sessionId, mode);
      } catch (err) {
        fail(err);
        return null;
      }
    },
    setDraftMode: remember,
  };
}
