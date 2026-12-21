import { timingSafeEqual } from 'node:crypto';
import {
  MAX_MCP_AUTH_FLOWS,
  MCP_AUTH_DEFAULT_CALLBACK_PATH,
  MCP_AUTH_THROTTLE_MAX_ENTRIES,
  MAX_PORT,
  MCP_AUTH_FLOW_TTL_MS,
  MCP_AUTH_MAX_ATTEMPTS,
  MCP_AUTH_MIN_INTERVAL_MS,
  MCP_AUTH_URL_MAX_CHARS,
  MILLIS_PER_SECOND,
} from './constants.js';
import { DomainError } from './errors.js';

/**
 * Claude Code serves these control requests and the SDK wrapper exposes them, but sdk.d.ts does
 * not declare them, so every use checks that they exist.
 * @typedef {object} McpAuthControls
 * @property {(serverName: string) => Promise<{authUrl?: string, requiresUserAction?: boolean, callbackExpected?: boolean, state?: string, callbackPort?: number} | undefined>} [mcpAuthenticate]
 * @property {(serverName: string, callbackUrl: string) => Promise<unknown>} [mcpSubmitOAuthCallbackUrl]
 * @property {(serverName: string) => Promise<unknown>} [mcpClearAuth]
 */
/** @typedef {{state: string, redirect: {origin: string, pathname: string}, expiresAt: number, attempts: number}} Flow */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * @param {string} left
 * @param {string} right
 */
function sameText(left, right) {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

/**
 * @param {unknown} raw
 * @returns {URL | null} a plain web address without credentials, or null
 */
function parseWebUrl(raw) {
  if (typeof raw !== 'string' || raw.length > MCP_AUTH_URL_MAX_CHARS) {
    return null;
  }
  try {
    const url = new URL(raw);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    return web && url.username === '' && url.password === '' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Where the browser ends up after the user signed in: the redirect address the authorization
 * request names, which must be a local one, else the callback listener Claude Code reported.
 * @param {URL} authUrl
 * @param {unknown} port
 * @returns {{origin: string, pathname: string} | null}
 */
function expectedRedirect(authUrl, port) {
  const named = parseWebUrl(authUrl.searchParams.get('redirect_uri'));
  if (named) {
    return named.protocol === 'http:' && LOOPBACK_HOSTS.has(named.hostname)
      ? { origin: named.origin, pathname: named.pathname }
      : null;
  }
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= MAX_PORT
    ? { origin: `http://localhost:${port}`, pathname: MCP_AUTH_DEFAULT_CALLBACK_PATH }
    : null;
}

/**
 * The sign in of MCP servers that need OAuth. Claude Code listens for the browser's redirect on
 * the host. The page is first opened with the host's browser opener, which on a remote workspace
 * can reach the laptop browser and bring the redirect back to the host. Otherwise the user's
 * browser cannot reach that listener, so the user pastes the address the browser ended on and
 * this replays it to Claude Code once it is known to belong to the pending flow.
 * Authorization codes live only in the pasted address: nothing here logs or traces it.
 * @param {{query: McpAuthControls, now: () => number, openUrl?: import('./host-browser.js').OpenUrl | null}} deps
 */
export function createAuthFlows({ query, now, openUrl = null }) {
  /** @type {Map<string, Flow>} */
  const flows = new Map();
  /** @type {Map<string, number>} */
  const lastStart = new Map();

  function prune() {
    for (const [name, flow] of flows) {
      if (flow.expiresAt <= now()) {
        flows.delete(name);
      }
    }
  }

  /** @param {string} name */
  function assertNotThrottled(name) {
    const wait = (lastStart.get(name) ?? -Infinity) + MCP_AUTH_MIN_INTERVAL_MS - now();
    if (wait > 0) {
      throw new DomainError('rate_limited', 'Sign in was started a moment ago; wait a little', {
        retryAfterSeconds: Math.ceil(wait / MILLIS_PER_SECOND),
      });
    }
    lastStart.set(name, now());
    if (lastStart.size > MCP_AUTH_THROTTLE_MAX_ENTRIES) {
      lastStart.delete(/** @type {string} */ (lastStart.keys().next().value));
    }
  }

  return {
    supported: () =>
      typeof query.mcpAuthenticate === 'function' &&
      typeof query.mcpSubmitOAuthCallbackUrl === 'function',

    canSignOut: () => typeof query.mcpClearAuth === 'function',

    /**
     * @param {string} name the server's real name
     * @returns {Promise<{status: 'authorized'} | {status: 'pending', authUrl: string, paste: boolean, openedOnHost: boolean, expiresAt: number}>}
     */
    async start(name) {
      if (!query.mcpAuthenticate) {
        throw new DomainError('auth_unavailable', 'This Claude Code cannot start a sign in here');
      }
      assertNotThrottled(name);
      let answer;
      try {
        answer = await query.mcpAuthenticate(name);
      } catch {
        throw new DomainError(
          'auth_unavailable',
          'Claude Code cannot sign in to this server here (the server may not support OAuth for this client, or a policy blocks it)',
        );
      }
      if (!answer || answer.requiresUserAction === false) {
        return { status: 'authorized' };
      }
      const authUrl = parseWebUrl(answer.authUrl);
      if (!authUrl) {
        throw new DomainError('auth_unavailable', 'The server gave no usable sign in address');
      }
      const expiresAt = now() + MCP_AUTH_FLOW_TTL_MS;
      const paste = answer.callbackExpected !== false;
      if (!paste) {
        return { status: 'pending', authUrl: authUrl.href, paste, openedOnHost: false, expiresAt };
      }
      const state = answer.state ?? authUrl.searchParams.get('state');
      const redirect = expectedRedirect(authUrl, answer.callbackPort);
      if (!state || !redirect) {
        throw new DomainError('auth_unavailable', 'The sign in cannot be completed from here');
      }
      prune();
      flows.delete(name);
      if (flows.size >= MAX_MCP_AUTH_FLOWS) {
        flows.delete(/** @type {string} */ (flows.keys().next().value));
      }
      flows.set(name, { state, redirect, expiresAt, attempts: 0 });
      const openedOnHost = openUrl === null ? false : await openUrl(authUrl.href);
      return { status: 'pending', authUrl: authUrl.href, paste, openedOnHost, expiresAt };
    },

    /**
     * @param {string} name the server's real name
     * @param {string} pasted the address the browser ended on
     */
    async complete(name, pasted) {
      prune();
      const flow = flows.get(name);
      if (!flow || !query.mcpSubmitOAuthCallbackUrl) {
        throw new DomainError('no_auth_flow', 'No sign in is waiting for this server; start again');
      }
      flow.attempts += 1;
      if (flow.attempts > MCP_AUTH_MAX_ATTEMPTS) {
        flows.delete(name);
        throw new DomainError('no_auth_flow', 'Too many wrong addresses; start the sign in again');
      }
      const url = parseWebUrl(pasted.trim());
      const { redirect } = flow;
      if (
        !url ||
        url.origin !== redirect.origin ||
        url.pathname !== redirect.pathname ||
        !(url.searchParams.has('code') || url.searchParams.has('error'))
      ) {
        throw new DomainError(
          'bad_callback',
          `Paste the whole address the browser ended on: it starts with ${redirect.origin}${redirect.pathname}?`,
        );
      }
      if (!sameText(url.searchParams.get('state') ?? '', flow.state)) {
        throw new DomainError('state_mismatch', 'That address belongs to another sign in');
      }
      // A replay finds nothing: the flow is spent whether or not Claude Code accepts the code
      flows.delete(name);
      try {
        await query.mcpSubmitOAuthCallbackUrl(name, url.href);
      } catch {
        throw new DomainError(
          'auth_failed',
          'Claude Code could not finish the sign in; start again',
        );
      }
    },

    /** @param {string} name the server's real name */
    async signOut(name) {
      if (typeof query.mcpClearAuth !== 'function') {
        throw new DomainError('auth_unavailable', 'This Claude Code cannot sign out here');
      }
      flows.delete(name);
      try {
        await query.mcpClearAuth(name);
      } catch {
        throw new DomainError('auth_failed', 'Claude Code could not sign out of this server');
      }
    },

    clear() {
      flows.clear();
    },
  };
}
