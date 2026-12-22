import { CODE_UNKNOWN } from '../constants.js';
import { ApiError, explain } from '../net/api.js';

/** @typedef {import('../../../protocol.js').McpServerView} McpServerView */
/** @typedef {import('./state.js').Action} Action */

/**
 * The sign in flow reads the code of a failure, so these answer an outcome instead of reporting through a toast.
 * @param {object} deps
 * @param {Pick<ReturnType<typeof import('../net/api.js').createApi>, 'reconnectMcp'|'setMcpEnabled'|'startMcpAuth'|'completeMcpAuth'|'signOutMcp'>} deps.api
 * @param {(action: Action) => void} deps.dispatch
 */
export function createMcpActions({ api, dispatch }) {
  /**
   * Applies the refreshed server list a call answers with, so the panel does not wait for the next frame.
   * @template {{servers: McpServerView[]}} T
   * @param {string} sessionId
   * @param {() => Promise<T>} call
   * @returns {Promise<{ok: true, result: T}|{ok: false, code: string, message: string}>}
   */
  async function run(sessionId, call) {
    try {
      const result = await call();
      dispatch({ type: 'mcp/loaded', sessionId, servers: result.servers });
      return { ok: true, result };
    } catch (err) {
      return {
        ok: false,
        code: err instanceof ApiError ? err.code : CODE_UNKNOWN,
        message: explain(err),
      };
    }
  }

  return {
    /**
     * @param {string} sessionId
     * @param {string} name
     */
    reconnectMcp: (sessionId, name) => run(sessionId, () => api.reconnectMcp(sessionId, name)),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @param {boolean} enabled
     */
    setMcpEnabled: (sessionId, name, enabled) =>
      run(sessionId, () => api.setMcpEnabled(sessionId, name, enabled)),
    /**
     * @param {string} sessionId
     * @param {string} name
     */
    startMcpAuth: (sessionId, name) => run(sessionId, () => api.startMcpAuth(sessionId, name)),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @param {string} url the address the browser was sent back to
     */
    finishMcpAuth: (sessionId, name, url) =>
      run(sessionId, () => api.completeMcpAuth(sessionId, name, url)),
    /**
     * @param {string} sessionId
     * @param {string} name
     */
    signOutMcp: (sessionId, name) => run(sessionId, () => api.signOutMcp(sessionId, name)),
  };
}
