import { DomainError } from './errors.js';
import { isRecord } from './record.js';

/** @typedef {Record<string, unknown>} PiRecord */
/** @typedef {import('./mcp.js').McpServerStatus} McpServerStatus */
/** @typedef {(record: PiRecord) => boolean} Watch claims a record pi sends while its command runs */
/**
 * @typedef {object} Login one `/mcp login` waiting in pi for the address the browser ended on
 * @property {string | null} url
 * @property {string | null} dialog the id of pi's request for the address
 * @property {boolean} signedIn
 * @property {boolean} cancelled
 * @property {boolean} finished
 * @property {Promise<void>} done
 */

// pi splits the arguments of /mcp on blanks
const NAME_RE = /^\S+$/;
const STATUS_RE =
  /^(.+): (connected, (\d+) tools|needs sign-in, run \/mcp login .+|failed|disabled|starting|connecting|closed|disconnected, reconnects on next call) \([^()]*\)$/;
const ERROR_INDENT = '    ';

/**
 * pi reconnects a disconnected server on its next call, so it waits like one that connects.
 * @param {string} state
 * @returns {McpServerStatus['status']}
 */
function statusOf(state) {
  if (state.startsWith('connected')) {
    return 'connected';
  }
  if (state.startsWith('needs sign-in')) {
    return 'needs-auth';
  }
  return state === 'failed' || state === 'disabled' ? state : 'pending';
}

/** @param {unknown} value */
const textOf = (value) => (typeof value === 'string' ? value : '');

/**
 * The servers in the text pi's `/mcp` shows outside its terminal UI: one line per server, its
 * state, its tool count when connected and its exposure, then its error indented below it.
 * @param {string} text
 * @returns {McpServerStatus[]}
 */
export function parseMcpStatus(text) {
  /** @type {McpServerStatus[]} */
  const servers = [];
  /** @type {McpServerStatus | null} */
  let current = null;
  for (const line of text.split('\n')) {
    if (current !== null && line.startsWith(ERROR_INDENT)) {
      const more = line.slice(ERROR_INDENT.length);
      current.error = current.error === undefined ? more : `${current.error}\n${more}`;
      continue;
    }
    const match = STATUS_RE.exec(line);
    current = match && {
      name: match[1],
      status: statusOf(match[2]),
      toolCount: match[3] === undefined ? 0 : Number(match[3]),
    };
    if (current !== null) {
      servers.push(current);
    }
  }
  return servers;
}

/** @param {string} name */
function addressable(name) {
  if (!NAME_RE.test(name)) {
    throw new DomainError('bad_request', 'pi cannot name a server with blanks in a command');
  }
}

/**
 * The MCP servers pi runs itself, for the MCP panel. pi has no RPC command for them, so this runs
 * pi's own `/mcp` commands and claims what they show (the status, the sign in address and the
 * request for the address the browser ended on) before it reaches the transcript.
 * @param {object} deps
 * @param {(command: PiRecord) => Promise<unknown>} deps.request
 * @param {(record: PiRecord) => void} deps.send
 */
export function createPiMcp({ request, send }) {
  /** @type {Set<Watch>} oldest first, so a sign in keeps what is meant for it */
  const watchers = new Set();
  /** @type {Map<string, Login>} */
  const logins = new Map();
  /** @type {Promise<McpServerStatus[]> | null} */
  let reading = null;

  // pi without its built in MCP would send `/mcp` to the model as a prompt
  async function native() {
    const data = await request({ type: 'get_commands' });
    const commands = isRecord(data) && Array.isArray(data.commands) ? data.commands : [];
    return commands.some(
      (command) =>
        isRecord(command) &&
        command.name === 'mcp' &&
        isRecord(command.sourceInfo) &&
        command.sourceInfo.source === 'builtin',
    );
  }

  /**
   * pi answers a command once it is done, so what it shows meanwhile belongs to it.
   * @param {string} command
   * @param {Watch} watch
   */
  async function run(command, watch) {
    watchers.add(watch);
    try {
      const data = await request({ type: 'prompt', message: command });
      if (!isRecord(data) || data.disposition !== 'handled') {
        throw new Error(`pi did not run ${command}`);
      }
    } finally {
      watchers.delete(watch);
    }
  }

  async function mustBeNative() {
    if (!(await native())) {
      throw new Error('pi runs no MCP servers of its own');
    }
  }

  /** @param {string} name */
  function cancel(name) {
    const login = logins.get(name);
    logins.delete(name);
    if (login && !login.finished && login.dialog !== null) {
      login.cancelled = true;
      send({ type: 'extension_ui_response', id: login.dialog, cancelled: true });
    }
  }

  async function readStatus() {
    if (!(await native())) {
      return [];
    }
    /** @type {string | null} */
    let text = null;
    await run('/mcp', (record) => {
      if (text !== null || record.method !== 'notify' || record.notifyType !== 'info') {
        return false;
      }
      text = textOf(record.message);
      return true;
    });
    return text === null ? [] : parseMcpStatus(text);
  }

  /** @param {string} name */
  async function startLogin(name) {
    const quoted = `"${name}"`;
    /** @type {Login} */
    const login = {
      url: null,
      dialog: null,
      signedIn: false,
      cancelled: false,
      finished: false,
      done: Promise.resolve(),
    };
    /** @type {() => void} */
    let markAsked = () => {};
    const asked = new Promise((resolve) => {
      markAsked = () => resolve(undefined);
    });
    /** @type {Watch} */
    // A cancelled sign in runs in pi until it notices, next to the one that replaced it
    const watch = (record) => {
      const message = textOf(record.message);
      if (login.cancelled) {
        return record.method === 'notify' && message === 'Sign-in cancelled.';
      }
      if (record.method === 'notify') {
        if (
          login.url === null &&
          message.startsWith(`Sign in to MCP server ${quoted} in your browser:\n`)
        ) {
          login.url = message.slice(message.indexOf('\n') + 1).trim();
          return true;
        }
        if (message.startsWith(`Signed in to MCP server ${quoted}`)) {
          login.signedIn = true;
          return true;
        }
        return false;
      }
      if (
        record.method === 'input' &&
        login.dialog === null &&
        textOf(record.title).startsWith(`Waiting for sign-in to ${quoted}`)
      ) {
        login.dialog = textOf(record.id);
        markAsked();
        return true;
      }
      return false;
    };
    login.done = run(`/mcp login ${name}`, watch).then(
      () => {
        login.finished = true;
      },
      () => {
        login.finished = true;
      },
    );
    logins.set(name, login);
    await Promise.race([asked, login.done]);
    return login;
  }

  return {
    /**
     * Offers pi's extension request to the commands running; true when one claimed it.
     * @param {PiRecord} record
     */
    claim(record) {
      for (const watch of watchers) {
        if (watch(record)) {
          return true;
        }
      }
      return false;
    },

    /** @type {import('./mcp.js').McpQuery & import('./mcp-auth.js').McpAuthControls} */
    query: {
      mcpServerStatus() {
        reading ??= readStatus().finally(() => {
          reading = null;
        });
        return reading;
      },

      /** @param {string} name */
      async reconnectMcpServer(name) {
        addressable(name);
        await mustBeNative();
        let answered = false;
        // Its answer, connected or why not, shows in the status that follows
        await run(`/mcp reconnect ${name}`, (record) => {
          if (answered || record.method !== 'notify') {
            return false;
          }
          answered = true;
          return true;
        });
      },

      /** @param {string} name */
      async mcpAuthenticate(name) {
        addressable(name);
        await mustBeNative();
        cancel(name);
        const login = await startLogin(name);
        if (login.dialog !== null && login.url !== null) {
          return { authUrl: login.url, requiresUserAction: true, callbackExpected: true };
        }
        cancel(name);
        await login.done;
        if (login.signedIn) {
          return { requiresUserAction: false };
        }
        throw new Error(`pi did not sign in to ${name}`);
      },

      /**
       * pi may have finished on its own, when the browser reached its listener on the host.
       * @param {string} name
       * @param {string} url
       */
      async mcpSubmitOAuthCallbackUrl(name, url) {
        const login = logins.get(name);
        if (!login) {
          throw new Error(`no sign in to ${name} waits`);
        }
        if (!login.finished && login.dialog !== null) {
          send({ type: 'extension_ui_response', id: login.dialog, value: url });
        }
        await login.done;
        logins.delete(name);
        if (!login.signedIn) {
          throw new Error(`pi did not sign in to ${name}`);
        }
      },
    },

    close() {
      for (const name of [...logins.keys()]) {
        cancel(name);
      }
    },
  };
}
