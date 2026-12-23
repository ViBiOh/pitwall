import {
  MAX_MCP_SERVERS,
  MCP_ACTION_TIMEOUT_MS,
  MCP_ERROR_MAX_CHARS,
  MCP_ERROR_READ_MAX_CHARS,
  MCP_NAME_MAX_CHARS,
  MCP_POLL_MS,
  MCP_RECONNECT_MIN_INTERVAL_MS,
  MCP_SOURCE_MAX_CHARS,
} from './constants.js';
import { DomainError } from './errors.js';
import { createIntervalGate } from './interval-gate.js';
import { createListeners } from './listeners.js';
import { createAuthFlows } from './mcp-auth.js';
import { createScrubber } from './scrub.js';
import { cleanText } from './text.js';

/** @typedef {import('../protocol.js').McpServerView} McpServerView */
/** @typedef {import('../protocol.js').McpStatus} McpStatus */
/**
 * The status Claude Code reports, or one from an agent that reports only how many tools a server
 * has.
 * @typedef {import('@anthropic-ai/claude-agent-sdk').McpServerStatus & {toolCount?: number}} McpServerStatus
 */
/** @typedef {import('./mcp-auth.js').McpAuthControls} McpAuthControls */
/**
 * @typedef {object} McpQuery
 * @property {() => Promise<McpServerStatus[]>} mcpServerStatus
 * @property {(name: string) => Promise<unknown>} reconnectMcpServer
 * @property {(name: string, enabled: boolean) => Promise<unknown>} [toggleMcpServer] absent when the agent cannot enable or disable a server
 */

/** @type {McpStatus[]} */
const STATUSES = ['connected', 'failed', 'needs-auth', 'pending', 'disabled'];
// Only remote servers sign in with OAuth, and one that needs a sign in has nothing to clear
const OAUTH_TRANSPORTS = new Set(['http', 'sse']);
const SIGNED_OUT_STATUSES = new Set(['needs-auth', 'disabled']);
const URL_CREDENTIALS_RE = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;

/** @param {McpServerStatus['config']} config */
function transportOf(config) {
  if (!config) {
    return undefined;
  }
  const type = /** @type {{type?: string}} */ (config).type;
  if (type === undefined || type === 'stdio') {
    return 'stdio';
  }
  return type === 'sse' || type === 'http' ? type : 'other';
}

/**
 * Only what the panel shows. The configuration (command, arguments, URL, headers, environment)
 * and the tool descriptions stay on the host.
 * @param {McpServerStatus} status
 * @param {{browserSignIn: boolean, signOut: boolean, scrub: (text: string) => string}} options
 * @returns {McpServerView | null}
 */
function toView(status, { browserSignIn, signOut, scrub }) {
  const name = cleanText(status.name, MCP_NAME_MAX_CHARS);
  if (name === '') {
    return null;
  }
  const state = STATUSES.find((candidate) => candidate === status.status) ?? 'pending';
  const source = cleanText(status.source ?? status.scope, MCP_SOURCE_MAX_CHARS);
  const transport = transportOf(status.config);
  const error = state === 'failed' ? cleanText(status.error, MCP_ERROR_READ_MAX_CHARS) : '';
  return {
    name,
    status: state,
    ...(source !== '' && { source }),
    toolCount: status.toolCount ?? status.tools?.length ?? 0,
    ...(error !== '' && {
      error: cleanText(
        scrub(error.replace(URL_CREDENTIALS_RE, '$1[redacted]@')),
        MCP_ERROR_MAX_CHARS,
      ),
    }),
    ...(transport && { transport }),
    ...(state === 'needs-auth' && { signIn: browserSignIn ? 'browser' : 'terminal' }),
    ...(signOut &&
      transport !== undefined &&
      OAUTH_TRANSPORTS.has(transport) &&
      !SIGNED_OUT_STATUSES.has(state) && { signOut: true }),
  };
}

/**
 * @param {Promise<unknown>} work
 * @param {number} limitMs
 */
async function settleWithin(work, limitMs) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    await Promise.race([
      work,
      new Promise((resolve) => {
        timer = setTimeout(resolve, limitMs);
      }),
    ]);
  } catch {
    // the status that follows shows what became of it
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The MCP servers of one live session: their status, reconnect and enable, the sign in, and a
 * snapshot that changes are pushed from. The agents send no message when a server changes, so
 * the status is polled, but only while a client watches the session.
 * @param {object} deps
 * @param {McpQuery & McpAuthControls} deps.query
 * @param {string[]} deps.secrets
 * @param {() => number} deps.now
 * @param {import('./host-browser.js').OpenUrl | null} [deps.openUrl] opens a sign in page on the host
 * @param {string} deps.label the agent named in error messages
 * @param {boolean} deps.canToggle the agent enables and disables a server, as its HarnessInfo says
 */
export function createMcpPanel({ query, secrets, now, openUrl = null, label, canToggle }) {
  const scrub = createScrubber(secrets);
  const auth = createAuthFlows({ query, now, openUrl, label });
  /** @type {McpServerView[]} */
  let views = [];
  let published = '[]';
  /** @type {Map<string, string>} the name shown, and the name the agent knows */
  let realNames = new Map();
  const reconnectGate = createIntervalGate({
    minMs: MCP_RECONNECT_MIN_INTERVAL_MS,
    now,
    message: 'That server was reconnected a moment ago',
  });
  /** @type {import('./listeners.js').Listeners<[McpServerView[]]>} */
  const listeners = createListeners();
  let watchers = 0;
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  let polling = false;
  let refreshStarted = 0;
  let refreshApplied = 0;
  let closed = false;

  /** @returns {Promise<McpServerView[]>} */
  async function refresh() {
    refreshStarted += 1;
    const sequence = refreshStarted;
    let statuses;
    try {
      statuses = await query.mcpServerStatus();
    } catch {
      throw new DomainError('not_live', `${label} is not available for this session`);
    }
    const options = { browserSignIn: auth.supported(), signOut: auth.canSignOut(), scrub };
    /** @type {Map<string, string>} */
    const names = new Map();
    /** @type {McpServerView[]} */
    const next = [];
    for (const status of Array.isArray(statuses) ? statuses : []) {
      const view = next.length < MAX_MCP_SERVERS ? toView(status, options) : null;
      if (view && !names.has(view.name)) {
        names.set(view.name, String(status.name));
        next.push(view);
      }
    }
    // An older status that arrives after a newer one must not overwrite it
    if (sequence < refreshApplied) {
      return views;
    }
    refreshApplied = sequence;
    realNames = names;
    views = next;
    const json = JSON.stringify(next);
    if (json !== published && !closed) {
      published = json;
      listeners.emit(next);
    }
    return next;
  }

  async function poll() {
    if (polling || closed) {
      return;
    }
    polling = true;
    try {
      await refresh();
    } catch {
      // the next tick tries again; a dead session is reported by the session itself
    } finally {
      polling = false;
    }
  }

  /**
   * @param {string} shown
   * @returns {Promise<string>} the name the agent knows
   */
  async function resolve(shown) {
    await refresh();
    const real = realNames.get(shown);
    if (real === undefined) {
      throw new DomainError('not_found', 'No such MCP server in this session');
    }
    return real;
  }

  return {
    servers: () => views,

    refresh,

    /** @param {string} shown */
    async reconnect(shown) {
      const real = await resolve(shown);
      reconnectGate.claim(real);
      await settleWithin(query.reconnectMcpServer(real), MCP_ACTION_TIMEOUT_MS);
      return refresh();
    },

    /**
     * Clears the tokens Claude Code keeps for the server, then reconnects it so it shows
     * needs-auth whether or not Claude Code drops the live connection itself.
     * @param {string} shown
     */
    async signOut(shown) {
      const real = await resolve(shown);
      if (!views.some((view) => view.name === shown && view.signOut === true)) {
        throw new DomainError('auth_unavailable', 'This server has no sign in to clear here');
      }
      reconnectGate.claim(real);
      await auth.signOut(real);
      await settleWithin(query.reconnectMcpServer(real), MCP_ACTION_TIMEOUT_MS);
      return refresh();
    },

    /**
     * @param {string} shown
     * @param {boolean} enabled
     */
    async setEnabled(shown, enabled) {
      const real = await resolve(shown);
      const toggle = query.toggleMcpServer;
      if (!canToggle || !toggle) {
        throw new DomainError('bad_request', `${label} cannot enable or disable a server here`);
      }
      await settleWithin(toggle.call(query, real, enabled), MCP_ACTION_TIMEOUT_MS);
      return refresh();
    },

    /** @param {string} shown */
    async startAuth(shown) {
      const real = await resolve(shown);
      const started = await auth.start(real);
      return { ...started, servers: started.status === 'authorized' ? await refresh() : views };
    },

    /**
     * @param {string} shown
     * @param {string} url
     */
    async completeAuth(shown, url) {
      const real = await resolve(shown);
      await auth.complete(real, url);
      return refresh();
    },

    /** @param {(servers: McpServerView[]) => void} listener */
    onChange(listener) {
      return listeners.add(listener);
    },

    /**
     * @returns {() => void} stops watching; the poll runs while at least one client watches
     */
    watch() {
      watchers += 1;
      if (timer === null && !closed) {
        timer = setInterval(poll, MCP_POLL_MS);
        timer.unref();
      }
      void poll();
      let watching = true;
      return () => {
        if (!watching) {
          return;
        }
        watching = false;
        watchers -= 1;
        if (watchers === 0 && timer !== null) {
          clearInterval(timer);
          timer = null;
        }
      };
    },

    close() {
      closed = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      auth.clear();
      listeners.clear();
    },
  };
}
