/**
 * An approval is for one exact call of one agent: key order inside objects does not matter, the
 * order of array items does.
 * @param {string} toolName
 * @param {unknown} input
 * @param {string | undefined} agentId
 */
const fingerprint = (toolName, input, agentId) =>
  `${agentId ?? ''}\0${toolName}\0${JSON.stringify(input ?? {}, (_key, value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  )}`;

/**
 * Approvals that let one retry of a call through, each spent by the call it was given for.
 * @param {object} deps
 * @param {() => number} deps.now
 * @param {number} deps.ttlMs
 */
export function createPermissionApprovals({ now, ttlMs }) {
  /** @type {Map<string, number>} fingerprint of an approved call to the time the approval expires */
  const approvals = new Map();

  function sweepExpired() {
    for (const [key, expiresAt] of approvals) {
      if (expiresAt <= now()) {
        approvals.delete(key);
      }
    }
  }

  return {
    /**
     * @param {string} toolName
     * @param {unknown} input
     * @param {string | undefined} agentId
     */
    grant(toolName, input, agentId) {
      sweepExpired();
      approvals.set(fingerprint(toolName, input, agentId), now() + ttlMs);
    },

    /**
     * @param {string} toolName
     * @param {unknown} input
     * @param {string | undefined} agentId
     * @returns {boolean} whether a live approval for this call existed; it is spent either way
     */
    consume(toolName, input, agentId) {
      if (approvals.size === 0) {
        return false;
      }
      const key = fingerprint(toolName, input, agentId);
      const expiresAt = approvals.get(key);
      approvals.delete(key);
      return expiresAt !== undefined && expiresAt > now();
    },

    clear: () => approvals.clear(),
  };
}
