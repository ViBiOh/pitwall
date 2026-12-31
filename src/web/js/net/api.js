import {
  CODE_BAD_RESPONSE,
  CODE_HTTP_ERROR,
  CODE_NETWORK,
  CODE_TIMEOUT,
  HTTP_NO_CONTENT,
  HTTP_UNAUTHORIZED,
  REQUEST_TIMEOUT_MS,
  UPLOAD_TIMEOUT_MS,
} from '../constants.js';
import { attachmentFields } from '../lib/attachment-types.js';
import { createTimer } from '../lib/timer.js';

/** @typedef {import('../../../protocol.js').ServerInfo} ServerInfo */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */
/** @typedef {import('../../../protocol.js').HistoryPage} HistoryPage */
/** @typedef {import('../../../protocol.js').SessionEvent} SessionEvent */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../../../protocol.js').CreateSessionBody} CreateSessionBody */
/** @typedef {import('../../../protocol.js').DecisionBody} DecisionBody */
/** @typedef {import('../../../protocol.js').SetModelBody} SetModelBody */
/** @typedef {import('../../../protocol.js').SetEffortBody} SetEffortBody */
/** @typedef {import('../../../protocol.js').EffortLevel} EffortLevel */
/** @typedef {import('../../../protocol.js').Attachment} Attachment */
/** @typedef {import('../../../protocol.js').SendMessageBody} SendMessageBody */
/** @typedef {import('../../../protocol.js').ArchivedFilter} ArchivedFilter */
/** @typedef {import('../../../protocol.js').CleanupBody} CleanupBody */
/** @typedef {import('../../../protocol.js').CleanupResult} CleanupResult */
/** @typedef {import('../../../protocol.js').McpServersResult} McpServersResult */
/** @typedef {import('../../../protocol.js').RenameBody} RenameBody */
/** @typedef {import('../../../protocol.js').SkillsResult} SkillsResult */
/** @typedef {import('../lib/mcp.js').McpAuthStart} McpAuthStart */

export class ApiError extends Error {
  /**
   * @param {number} status 0 for network failures
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/**
 * @param {unknown} err
 * @returns {string} text safe to show: the server's own message, or a generic one
 */
export function explain(err) {
  return err instanceof ApiError ? err.message : 'Something went wrong';
}

/**
 * @param {any} payload the body of an error answer, `{error: {code, message}}` when the server sent it
 * @returns {{code: string|null, message: string|null}}
 */
export function errorDetail(payload) {
  const detail = payload?.error;
  return {
    code: typeof detail?.code === 'string' ? detail.code : null,
    message: typeof detail?.message === 'string' ? detail.message : null,
  };
}

/**
 * @param {unknown} err
 * @param {{status?: number, code?: string}} match each field given must equal the error's
 * @returns {boolean}
 */
export function isApiError(err, { status, code }) {
  return (
    err instanceof ApiError &&
    (status === undefined || err.status === status) &&
    (code === undefined || err.code === code)
  );
}

/**
 * @param {string} path
 * @param {Record<string, string|number|boolean|null|undefined>} params null, undefined and false are left out
 * @returns {string}
 */
function withQuery(path, params) {
  const pairs = Object.entries(params)
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
  return pairs.length === 0 ? path : `${path}?${pairs.join('&')}`;
}

/**
 * @template Handle
 * @param {object} deps
 * @param {typeof fetch} deps.fetch
 * @param {() => string|null} deps.getToken
 * @param {() => void} [deps.onUnauthorized] called when the server refuses the token
 * @param {import('../lib/timer.js').Timers<Handle>} deps.timers
 * @param {number} [deps.timeoutMs]
 * @param {number} [deps.uploadTimeoutMs] for the requests that carry attachments
 */
export function createApi({
  fetch: doFetch,
  getToken,
  onUnauthorized = () => {},
  timers,
  timeoutMs = REQUEST_TIMEOUT_MS,
  uploadTimeoutMs = UPLOAD_TIMEOUT_MS,
}) {
  /**
   * @param {string} method
   * @param {string} path
   * @param {object} [options]
   * @param {unknown} [options.body]
   * @param {boolean} [options.authenticated] false for the login call, which has no token yet
   * @param {boolean} [options.binary] the answer is a file, not JSON; errors are JSON either way
   * @param {number} [options.limitMs] how long the whole exchange may take
   * @returns {Promise<any>}
   */
  async function request(
    method,
    path,
    { body, authenticated = true, binary = false, limitMs = timeoutMs } = {},
  ) {
    /** @type {Record<string, string>} */
    const headers = authenticated ? { Authorization: `Bearer ${getToken() ?? ''}` } : {};
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = createTimer(timers);
    timer.start(() => {
      timedOut = true;
      controller.abort();
    }, limitMs);
    try {
      return await exchange(method, path, headers, body, controller.signal, authenticated, binary);
    } catch (err) {
      if (timedOut) {
        throw new ApiError(0, CODE_TIMEOUT, 'The server took too long to answer');
      }
      throw err;
    } finally {
      timer.cancel();
    }
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {Record<string, string>} headers
   * @param {unknown} body
   * @param {AbortSignal} signal
   * @param {boolean} authenticated
   * @param {boolean} binary
   * @returns {Promise<any>}
   */
  async function exchange(method, path, headers, body, signal, authenticated, binary) {
    let response;
    try {
      response = await doFetch(path, {
        method,
        headers,
        signal,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, CODE_NETWORK, 'Cannot reach the server');
    }
    if (response.status === HTTP_NO_CONTENT) {
      return null;
    }
    if (binary && response.ok) {
      try {
        return await response.blob();
      } catch {
        throw new ApiError(0, CODE_NETWORK, 'Cannot reach the server');
      }
    }
    /** @type {any} */
    let payload;
    try {
      payload = await response.json();
    } catch {
      if (signal.aborted) {
        throw new ApiError(0, CODE_NETWORK, 'Cannot reach the server');
      }
      payload = undefined;
    }
    if (response.status === HTTP_UNAUTHORIZED && authenticated) {
      onUnauthorized();
    }
    if (!response.ok) {
      const { code, message } = errorDetail(payload);
      throw new ApiError(
        response.status,
        code ?? CODE_HTTP_ERROR,
        message ?? `Request failed (${response.status})`,
      );
    }
    if (payload === undefined) {
      throw new ApiError(
        response.status,
        CODE_BAD_RESPONSE,
        'The server sent an unexpected answer',
      );
    }
    return payload;
  }

  /**
   * @param {{images?: unknown[], files?: unknown[]}} body
   * @returns {number}
   */
  const limitFor = (body) =>
    (body.images?.length ?? 0) + (body.files?.length ?? 0) > 0 ? uploadTimeoutMs : timeoutMs;

  /** @param {string} sessionId */
  const session = (sessionId) => `/api/sessions/${encodeURIComponent(sessionId)}`;
  /** @param {string} sessionId */
  const past = (sessionId) => `/api/history/${encodeURIComponent(sessionId)}`;
  /**
   * @param {string} sessionId
   * @param {string} name
   */
  const mcp = (sessionId, name) => `${session(sessionId)}/mcp/${encodeURIComponent(name)}`;

  return {
    /** @returns {Promise<ServerInfo>} */
    info: () => request('GET', '/api/info'),
    /**
     * @param {string} code from a one time login link
     * @returns {Promise<{token: string}>}
     */
    login: (code) => request('POST', '/api/login', { body: { code }, authenticated: false }),
    /**
     * @param {CreateSessionBody} body
     * @returns {Promise<{session: SessionSummary}>}
     */
    createSession: (body) => request('POST', '/api/sessions', { body, limitMs: limitFor(body) }),
    /**
     * @param {string} sessionId
     * @param {string} text
     * @param {Attachment[]} [attachments]
     * @param {boolean} [shell] text is a `!` command, without the `!`
     * @returns {Promise<{uuid: string}>}
     */
    send(sessionId, text, attachments = [], shell = false) {
      /** @type {SendMessageBody} */
      const body = {
        text,
        ...attachmentFields(attachments),
        ...(shell && { shell: true }),
      };
      return request('POST', `${session(sessionId)}/messages`, {
        body,
        limitMs: limitFor(body),
      });
    },
    /**
     * @param {string} sessionId
     * @param {string} uuid a message that waits behind the running turn
     */
    sendNow: (sessionId, uuid) =>
      request('POST', `${session(sessionId)}/messages/${encodeURIComponent(uuid)}/send-now`, {
        body: {},
      }),
    /** @param {string} sessionId */
    interrupt: (sessionId) => request('POST', `${session(sessionId)}/interrupt`, { body: {} }),
    /**
     * @param {string} sessionId
     * @param {string} taskId
     */
    stopTask: (sessionId, taskId) =>
      request('POST', `${session(sessionId)}/tasks/${encodeURIComponent(taskId)}/stop`, {
        body: {},
      }),
    /**
     * @param {string} sessionId
     * @param {PermissionMode} permissionMode
     * @returns {Promise<{permissionMode: PermissionMode}>}
     */
    setMode: (sessionId, permissionMode) =>
      request('POST', `${session(sessionId)}/mode`, { body: { permissionMode } }),
    /**
     * @param {string} sessionId
     * @param {string} model a ModelOption value
     * @returns {Promise<SetModelBody>}
     */
    setModel: (sessionId, model) =>
      request('POST', `${session(sessionId)}/model`, { body: { model } }),
    /**
     * @param {string} sessionId
     * @param {EffortLevel} effort
     * @returns {Promise<SetEffortBody>}
     */
    setEffort: (sessionId, effort) =>
      request('POST', `${session(sessionId)}/effort`, { body: { effort } }),
    /**
     * @param {string} sessionId
     * @param {string} requestId
     * @param {DecisionBody} body
     */
    decide: (sessionId, requestId, body) =>
      request('POST', `${session(sessionId)}/permissions/${encodeURIComponent(requestId)}`, {
        body,
      }),
    /**
     * @param {string} sessionId
     * @returns {Promise<SkillsResult>}
     */
    skills: (sessionId) => request('GET', `${session(sessionId)}/skills`),
    /** @param {string} sessionId */
    close: (sessionId) => request('DELETE', session(sessionId)),
    /**
     * Refused with 409 session_started once something was sent to the session.
     * @param {string} sessionId
     */
    closeUnstarted: (sessionId) =>
      request('DELETE', withQuery(session(sessionId), { unstarted: true })),
    /**
     * @param {number} offset
     * @param {number} limit
     * @param {string|null} [cwd] only the sessions of this directory
     * @param {ArchivedFilter} [archived] the server leaves archived sessions out unless asked
     * @returns {Promise<HistoryPage>}
     */
    history(offset, limit, cwd = null, archived = 'exclude') {
      return request(
        'GET',
        withQuery('/api/history', {
          offset,
          limit,
          cwd,
          archived: archived === 'exclude' ? null : archived,
        }),
      );
    },
    /**
     * @param {string} sessionId
     * @returns {Promise<{session: PastSession, events: SessionEvent[], trimmed: boolean}>}
     */
    historyOf: (sessionId) => request('GET', past(sessionId)),
    /**
     * Works for a live session too: the image is read from the transcript the agent keeps.
     * @param {string} sessionId
     * @param {string} uuid of the user message
     * @param {number} index position among the images of that message
     * @returns {Promise<Blob>}
     */
    image: (sessionId, uuid, index) =>
      request('GET', `${past(sessionId)}/images/${encodeURIComponent(uuid)}/${index}`, {
        binary: true,
      }),
    /**
     * @param {string} sessionId
     * @param {boolean} archived false restores the session
     * @param {boolean} [force] archive a session that was active in the last two minutes
     * @returns {Promise<{}>}
     */
    archiveSession: (sessionId, archived, force = false) =>
      request('POST', `${past(sessionId)}/archive`, {
        body: { archived, ...(force && { force: true }) },
      }),
    /**
     * @param {string} sessionId a past session; the transcript is removed for good
     * @param {boolean} [force] delete a session that was active in the last two minutes
     */
    deleteSession: (sessionId, force = false) =>
      request('DELETE', withQuery(past(sessionId), { force })),
    /**
     * Works for a live session too.
     * @param {string} sessionId
     * @param {string} title
     * @returns {Promise<RenameBody>} the title as the server saved it
     */
    renameSession: (sessionId, title) =>
      request('POST', `${past(sessionId)}/title`, { body: { title } }),
    /**
     * Works for a live session too.
     * @param {string} sessionId
     * @param {string} upToMessageId
     * @returns {Promise<{sessionId: string}>} the new past session
     */
    fork: (sessionId, upToMessageId) =>
      request('POST', `${past(sessionId)}/fork`, { body: { upToMessageId } }),
    /**
     * @param {CleanupBody} body
     * @returns {Promise<CleanupResult>}
     */
    cleanup: (body) => request('POST', '/api/history/cleanup', { body }),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @returns {Promise<McpServersResult>} the refreshed list of servers
     */
    reconnectMcp: (sessionId, name) =>
      request('POST', `${mcp(sessionId, name)}/reconnect`, { body: {} }),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @param {boolean} enabled
     * @returns {Promise<McpServersResult>} the refreshed list of servers
     */
    setMcpEnabled: (sessionId, name, enabled) =>
      request('POST', `${mcp(sessionId, name)}/enabled`, { body: { enabled } }),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @returns {Promise<McpAuthStart>}
     */
    startMcpAuth: (sessionId, name) =>
      request('POST', `${mcp(sessionId, name)}/auth`, { body: {} }),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @param {string} url the address the browser ended on after signing in
     * @returns {Promise<McpServersResult>}
     */
    completeMcpAuth: (sessionId, name, url) =>
      request('POST', `${mcp(sessionId, name)}/auth/callback`, { body: { url } }),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @returns {Promise<McpServersResult>}
     */
    signOutMcp: (sessionId, name) => request('DELETE', `${mcp(sessionId, name)}/auth`),
  };
}
