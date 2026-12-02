import { HTTP_TOO_MANY_REQUESTS, HTTP_UNAUTHORIZED } from '../constants.js';
import { ApiError } from '../net/api.js';

export const TOKEN_KEY = 'pitwall.token';

export const LOGIN_EXPIRED =
  'This login link expired or was already used. Run `make url` on the server for a new one.';
export const SIGNED_OUT =
  'You were signed out. Run `make url` on the server and open the new link.';
const THROTTLED = 'Too many attempts. Wait a minute and try again.';
const NO_TOKEN = 'Paste the login link that `make url` prints on the server.';

/**
 * @param {string} value a pasted login link, or the bare code
 * @returns {string}
 */
export function loginCodeIn(value) {
  const match = /[#&?]login=([^&\s]+)/.exec(value);
  return (match ? match[1] : value).trim();
}

/**
 * @param {unknown} err
 * @returns {string}
 */
function loginMessage(err) {
  if (!(err instanceof ApiError)) {
    return 'Something went wrong';
  }
  if (err.status === HTTP_UNAUTHORIZED || err.code === 'invalid_code') {
    return LOGIN_EXPIRED;
  }
  return err.status === HTTP_TOO_MANY_REQUESTS ? THROTTLED : err.message;
}

/**
 * The long lived token lives in memory and in storage, never in a URL.
 * @param {object} deps
 * @param {{read: (key: string) => string|null, write: (key: string, value: string) => void, remove: (key: string) => void}} deps.prefs
 * @param {(code: string) => Promise<{token: string}>} deps.redeem
 */
export function createAuth({ prefs, redeem }) {
  /** @type {string|null} */
  let current = null;

  return {
    token: () => current,
    /** @returns {boolean} whether a token was stored */
    restore() {
      current = prefs.read(TOKEN_KEY);
      return current !== null;
    },
    /**
     * @param {string} code
     * @returns {Promise<{ok: true}|{ok: false, message: string}>}
     */
    async redeem(code) {
      if (code === '') {
        return { ok: false, message: NO_TOKEN };
      }
      try {
        const { token } = await redeem(code);
        current = token;
        prefs.write(TOKEN_KEY, token);
        return { ok: true };
      } catch (err) {
        return { ok: false, message: loginMessage(err) };
      }
    },
    signOut() {
      current = null;
      prefs.remove(TOKEN_KEY);
    },
    /** @returns {'same'|'changed'|'removed'} what another tab did to the stored token */
    sync() {
      const stored = prefs.read(TOKEN_KEY);
      if (stored === current) {
        return 'same';
      }
      current = stored;
      return stored === null ? 'removed' : 'changed';
    },
  };
}
