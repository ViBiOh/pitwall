import {
  HTTP_NO_CONTENT,
  HTTP_UNAUTHORIZED,
  REQUEST_TIMEOUT_MS,
  UPLOAD_TIMEOUT_MS,
} from '../constants.js';
import { attachmentFields } from '../lib/attachment-types.js';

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
 * @param {object} deps
 * @param {typeof fetch} deps.fetch
 * @param {() => string|null} deps.getToken
 * @param {() => void} [deps.onUnauthorized] called when the server refuses the token
 * @param {number} [deps.timeoutMs]
 * @param {number} [deps.uploadTimeoutMs] for the requests that carry attachments
 */
export function createApi({
  fetch: doFetch,
  getToken,
  onUnauthorized = () => {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  uploadTimeoutMs = UPLOAD_TIMEOUT_MS,
}) {
  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {boolean} [authenticated] false for the login call, which has no token yet
   * @param {boolean} [binary] the answer is a file, not JSON; errors are JSON either way
   * @param {number} [limitMs] how long the whole exchange may take
   * @returns {Promise<any>}
   */
  async function request(
    method,
    path,
    body,
    authenticated = true,
    binary = false,
    limitMs = timeoutMs,
  ) {
    /** @type {Record<string, string>} */
    const headers = authenticated ? { Authorization: `Bearer ${getToken() ?? ''}` } : {};
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, limitMs);
    try {
      return await exchange(method, path, headers, body, controller.signal, authenticated, binary);
    } catch (err) {
      if (timedOut) {
        throw new ApiError(0, 'timeout', 'The server took too long to answer');
      }
      throw err;
    } finally {
      clearTimeout(timer);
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
      throw new ApiError(0, 'network', 'Cannot reach the server');
    }
    if (response.status === HTTP_NO_CONTENT) {
      return null;
    }
    if (binary && response.ok) {
      try {
        return await response.blob();
      } catch {
        throw new ApiError(0, 'network', 'Cannot reach the server');
      }
    }
    /** @type {any} */
    let payload;
    try {
      payload = await response.json();
    } catch {
      if (signal.aborted) {
        throw new ApiError(0, 'network', 'Cannot reach the server');
      }
      payload = undefined;
    }
    if (response.status === HTTP_UNAUTHORIZED && authenticated) {
      onUnauthorized();
    }
    if (!response.ok) {
      const detail = payload?.error;
      throw new ApiError(
        response.status,
        typeof detail?.code === 'string' ? detail.code : 'http_error',
        typeof detail?.message === 'string'
          ? detail.message
          : `Request failed (${response.status})`,
      );
    }
    if (payload === undefined) {
      throw new ApiError(response.status, 'bad_response', 'The server sent an unexpected answer');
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

  return {
    /** @returns {Promise<ServerInfo>} */
    info: () => request('GET', '/api/info'),
    /**
     * @param {string} code from a one time login link
     * @returns {Promise<{token: string}>}
     */
    login: (code) => request('POST', '/api/login', { code }, false),
    /**
     * @param {CreateSessionBody} body
     * @returns {Promise<{session: SessionSummary}>}
     */
    createSession: (body) => request('POST', '/api/sessions', body, true, false, limitFor(body)),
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
      return request('POST', `${session(sessionId)}/messages`, body, true, false, limitFor(body));
    },
    /** @param {string} sessionId */
    interrupt: (sessionId) => request('POST', `${session(sessionId)}/interrupt`, {}),
    /**
     * @param {string} sessionId
     * @param {string} taskId
     */
    stopTask: (sessionId, taskId) =>
      request('POST', `${session(sessionId)}/tasks/${encodeURIComponent(taskId)}/stop`, {}),
    /**
     * @param {string} sessionId
     * @param {PermissionMode} permissionMode
     * @returns {Promise<{permissionMode: PermissionMode}>}
     */
    setMode: (sessionId, permissionMode) =>
      request('POST', `${session(sessionId)}/mode`, { permissionMode }),
    /**
     * @param {string} sessionId
     * @param {string} model a ModelOption value
     * @returns {Promise<SetModelBody>}
     */
    setModel: (sessionId, model) => request('POST', `${session(sessionId)}/model`, { model }),
    /**
     * @param {string} sessionId
     * @param {EffortLevel} effort
     * @returns {Promise<SetEffortBody>}
     */
    setEffort: (sessionId, effort) => request('POST', `${session(sessionId)}/effort`, { effort }),
    /**
     * @param {string} sessionId
     * @param {string} requestId
     * @param {DecisionBody} body
     */
    decide: (sessionId, requestId, body) =>
      request('POST', `${session(sessionId)}/permissions/${encodeURIComponent(requestId)}`, body),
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
    closeUnstarted: (sessionId) => request('DELETE', `${session(sessionId)}?unstarted=true`),
    /**
     * @param {number} offset
     * @param {number} limit
     * @param {string|null} [cwd] only the sessions of this directory
     * @param {ArchivedFilter} [archived] the server leaves archived sessions out unless asked
     * @returns {Promise<HistoryPage>}
     */
    history(offset, limit, cwd = null, archived = 'exclude') {
      const filter = cwd === null ? '' : `&cwd=${encodeURIComponent(cwd)}`;
      const scope = archived === 'exclude' ? '' : `&archived=${archived}`;
      return request('GET', `/api/history?offset=${offset}&limit=${limit}${filter}${scope}`);
    },
    /**
     * @param {string} sessionId
     * @returns {Promise<{session: PastSession, events: SessionEvent[], trimmed: boolean}>}
     */
    historyOf: (sessionId) => request('GET', past(sessionId)),
    /**
     * Works for a live session too: the image is read from the transcript Claude Code keeps.
     * @param {string} sessionId
     * @param {string} uuid of the user message
     * @param {number} index position among the images of that message
     * @returns {Promise<Blob>}
     */
    image: (sessionId, uuid, index) =>
      request(
        'GET',
        `${past(sessionId)}/images/${encodeURIComponent(uuid)}/${index}`,
        undefined,
        true,
        true,
      ),
    /**
     * @param {string} sessionId
     * @param {boolean} archived false restores the session
     * @param {boolean} [force] archive a session that was active in the last two minutes
     * @returns {Promise<{}>}
     */
    archiveSession: (sessionId, archived, force = false) =>
      request('POST', `${past(sessionId)}/archive`, {
        archived,
        ...(force ? { force: true } : {}),
      }),
    /**
     * @param {string} sessionId a past session; the transcript is removed for good
     * @param {boolean} [force] delete a session that was active in the last two minutes
     */
    deleteSession: (sessionId, force = false) =>
      request('DELETE', `${past(sessionId)}${force ? '?force=true' : ''}`),
    /**
     * Works for a live session too.
     * @param {string} sessionId
     * @param {string} title
     * @returns {Promise<RenameBody>} the title as the server saved it
     */
    renameSession: (sessionId, title) => request('POST', `${past(sessionId)}/title`, { title }),
    /**
     * Works for a live session too.
     * @param {string} sessionId
     * @param {string} upToMessageId
     * @returns {Promise<{sessionId: string}>} the new past session
     */
    fork: (sessionId, upToMessageId) =>
      request('POST', `${past(sessionId)}/fork`, { upToMessageId }),
    /**
     * @param {CleanupBody} body
     * @returns {Promise<CleanupResult>}
     */
    cleanup: (body) => request('POST', '/api/history/cleanup', body),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @returns {Promise<McpServersResult>} the refreshed list of servers
     */
    reconnectMcp: (sessionId, name) =>
      request('POST', `${session(sessionId)}/mcp/${encodeURIComponent(name)}/reconnect`, {}),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @param {boolean} enabled
     * @returns {Promise<McpServersResult>} the refreshed list of servers
     */
    setMcpEnabled: (sessionId, name, enabled) =>
      request('POST', `${session(sessionId)}/mcp/${encodeURIComponent(name)}/enabled`, {
        enabled,
      }),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @returns {Promise<McpAuthStart>}
     */
    startMcpAuth: (sessionId, name) =>
      request('POST', `${session(sessionId)}/mcp/${encodeURIComponent(name)}/auth`, {}),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @param {string} url the address the browser ended on after signing in
     * @returns {Promise<McpServersResult>}
     */
    completeMcpAuth: (sessionId, name, url) =>
      request('POST', `${session(sessionId)}/mcp/${encodeURIComponent(name)}/auth/callback`, {
        url,
      }),
    /**
     * @param {string} sessionId
     * @param {string} name
     * @returns {Promise<McpServersResult>}
     */
    signOutMcp: (sessionId, name) =>
      request('DELETE', `${session(sessionId)}/mcp/${encodeURIComponent(name)}/auth`),
  };
}
