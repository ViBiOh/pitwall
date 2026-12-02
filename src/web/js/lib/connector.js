import { HTTP_UNAUTHORIZED } from '../constants.js';
import { ApiError, explain } from '../net/api.js';
import { SIGNED_OUT, loginCodeIn } from './auth.js';

/** @typedef {import('../../../protocol.js').ServerInfo} ServerInfo */

/**
 * Turns a login link, or the token stored by an earlier visit, into a loaded server.
 * @param {object} deps
 * @param {ReturnType<typeof import('./auth.js').createAuth>} deps.auth
 * @param {() => Promise<ServerInfo>} deps.loadInfo
 * @param {(info: ServerInfo) => void} deps.onReady
 * @param {(message: string|null) => void} deps.onLogin shows the login screen
 */
export function createConnector({ auth, loadInfo, onReady, onLogin }) {
  return {
    /** @param {string|null} input a pasted login link or code, null to use the stored token */
    async connect(input) {
      /** @type {string|null} */
      let notice = null;
      if (input !== null) {
        const result = await auth.redeem(loginCodeIn(input));
        if (!result.ok) {
          // A link used in another tab is spent, but that tab left a working token behind.
          if (!auth.restore()) {
            onLogin(result.message);
            return;
          }
          notice = result.message;
        }
      } else if (!auth.restore()) {
        onLogin(null);
        return;
      }
      try {
        onReady(await loadInfo());
      } catch (err) {
        if (err instanceof ApiError && err.status === HTTP_UNAUTHORIZED) {
          auth.signOut();
          onLogin(notice ?? SIGNED_OUT);
          return;
        }
        onLogin(explain(err));
      }
    },
  };
}
