import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { isAbsolute, join } from 'node:path';
import {
  HEADERS_TIMEOUT_MS,
  HTTP_STATUS,
  LARGE_BODY_RETRY_SECONDS,
  MAX_BODY_BYTES,
  MAX_CONCURRENT_LARGE_BODIES,
  MAX_LOGIN_BODY_BYTES,
  RANDOM_ID_BYTES,
  REQUEST_TIMEOUT_MS,
  SHORT_ID_CHARS,
} from './constants.js';
import { createCleanup } from './cleanup.js';
import { createHistory } from './history.js';
import { createLiveList } from './live-list.js';
import { consumeLoginCode } from './login-codes.js';
import { createLoginThrottle } from './login-throttle.js';
import { assertBodyAllowed, HttpError, readJson, sendEmpty, sendError, sendJson } from './http.js';
import { createProjectRoot } from './project-root.js';
import { createRoutes } from './routes.js';
import { createRouter } from './router.js';
import { secretValuesOf } from './scrub.js';
import { SECURITY_HEADERS, isAllowedHost, isAllowedOrigin } from './security.js';
import { createSessionManager } from './session-manager.js';
import { pickVariant } from './static.js';
import { createStreamHandler } from './stream.js';
import { isAuthorized } from './token.js';
import { parseLogin } from './validate.js';

/**
 * @param {string} url
 * @returns {{pathname: string, search: string}}
 */
function splitUrl(url) {
  const index = url.indexOf('?');
  return index === -1
    ? { pathname: url, search: '' }
    : { pathname: url.slice(0, index), search: url.slice(index + 1) };
}

/**
 * @param {string | undefined} header
 * @param {string} etag
 */
function matchesEtag(header, etag) {
  return (header ?? '')
    .split(',')
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === '*' || candidate === etag);
}

/**
 * @param {object} deps
 * @param {Parameters<typeof createRoutes>[0]['config'] & Parameters<typeof createSessionManager>[0]['config'] & {stateDir: string}} deps.config
 * @param {import('./sdk.js').Agent} deps.agent
 * @param {Record<string, string | undefined>} deps.env
 * @param {string} deps.version
 * @param {string} deps.token
 * @param {Map<string, import('./static.js').StaticFile>} deps.files
 * @param {import('../protocol.js').ThemeInfo[]} [deps.themes]
 * @param {import('./log.js').Logger} deps.log
 * @param {() => number} [deps.now]
 * @param {import('./host-browser.js').OpenUrl | null} [deps.openUrl] opens MCP sign in pages on the host
 */
export function createApp({
  config,
  agent,
  env,
  version,
  token,
  files,
  themes = [],
  log,
  now = Date.now,
  openUrl = null,
}) {
  const root = createProjectRoot(config.root);
  const history = createHistory({ agent, root, now });
  const live = createLiveList({ stateDir: config.stateDir, log });
  const manager = createSessionManager({
    agent,
    config,
    env,
    history,
    root,
    secrets: [token, ...secretValuesOf(env)],
    log,
    now,
    openUrl,
    onLive: (entries) => live.save(entries),
  });
  const configDir = env.CLAUDE_CONFIG_DIR;
  const cleanup = createCleanup({
    agent,
    history,
    liveIds: () => manager.ids(),
    lock: (sessionId) => manager.lock(sessionId),
    onChange: () => manager.bumpHistoryRevision(),
    log,
    projectsDir: join(
      configDir && isAbsolute(configDir) ? configDir : join(config.home, '.claude'),
      'projects',
    ),
  });
  const stream = createStreamHandler({
    manager,
    version,
    bootId: randomBytes(RANDOM_ID_BYTES).toString('hex'),
  });
  const router = createRouter(
    createRoutes({ config, version, manager, history, cleanup, stream, themes }),
  );
  const loginThrottle = createLoginThrottle({ now });
  let largeBodies = 0;

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} host
   */
  async function login(req, res, host) {
    if (req.method !== 'POST') {
      throw new HttpError(
        HTTP_STATUS.METHOD_NOT_ALLOWED,
        'method_not_allowed',
        'Method not allowed',
        { Allow: 'POST' },
      );
    }
    if (!isAllowedOrigin(req.headers.origin, host)) {
      throw new HttpError(HTTP_STATUS.FORBIDDEN, 'forbidden_origin', 'Origin not allowed');
    }
    // Codes cannot be guessed, so the throttle only slows what fails: a valid code is always taken
    const wait = loginThrottle.retryAfter();
    try {
      assertBodyAllowed(req, { limit: MAX_LOGIN_BODY_BYTES });
      const { code } = parseLogin(await readJson(req, { limit: MAX_LOGIN_BODY_BYTES }));
      if (!(await consumeLoginCode(config.stateDir, code, { now }))) {
        throw new HttpError(
          HTTP_STATUS.UNAUTHORIZED,
          'invalid_code',
          'This login link was already used or has expired; run `make url` for a new one',
        );
      }
    } catch (err) {
      if (wait > 0) {
        throw new HttpError(
          HTTP_STATUS.TOO_MANY_REQUESTS,
          'rate_limited',
          'Too many wrong login codes; wait a little',
          { 'Retry-After': String(wait) },
        );
      }
      loginThrottle.fail();
      throw err;
    }
    sendJson(res, HTTP_STATUS.OK, { token });
  }

  /**
   * Bodies that may hold images stay in memory until the request ends, so only a few run at once.
   * @template Result
   * @param {number} bodyLimit
   * @param {() => Promise<Result>} work
   * @returns {Promise<Result>}
   */
  async function withBodyBudget(bodyLimit, work) {
    if (bodyLimit <= MAX_BODY_BYTES) {
      return work();
    }
    if (largeBodies >= MAX_CONCURRENT_LARGE_BODIES) {
      throw new HttpError(
        HTTP_STATUS.TOO_MANY_REQUESTS,
        'rate_limited',
        'Too many large uploads at once; try again in a moment',
        { 'Retry-After': String(LARGE_BODY_RETRY_SECONDS) },
      );
    }
    largeBodies += 1;
    try {
      return await work();
    } finally {
      largeBodies -= 1;
    }
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} pathname
   */
  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET') {
      throw new HttpError(
        HTTP_STATUS.METHOD_NOT_ALLOWED,
        'method_not_allowed',
        'Method not allowed',
        { Allow: 'GET' },
      );
    }
    const file = files.get(pathname);
    if (!file) {
      throw new HttpError(HTTP_STATUS.NOT_FOUND, 'not_found', 'Not found');
    }
    const { encoding, body, etag } = pickVariant(file, req.headers['accept-encoding']);
    const headers = { 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding' };
    if (matchesEtag(req.headers['if-none-match'], etag)) {
      sendEmpty(res, HTTP_STATUS.NOT_MODIFIED, headers);
      return;
    }
    res.writeHead(HTTP_STATUS.OK, {
      ...headers,
      ...(encoding && { 'Content-Encoding': encoding }),
      'Content-Type': file.type,
      'Content-Length': body.length,
    });
    res.end(body);
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  async function dispatch(req, res) {
    const { host } = req.headers;
    if (!isAllowedHost(host)) {
      throw new HttpError(HTTP_STATUS.FORBIDDEN, 'forbidden_host', 'Host not allowed');
    }
    const { pathname, search } = splitUrl(req.url ?? '');
    if (!pathname.startsWith('/api/')) {
      serveStatic(req, res, pathname);
      return;
    }
    if (pathname === '/api/login') {
      await login(req, res, /** @type {string} */ (host));
      return;
    }
    if (!isAuthorized(req.headers.authorization, token)) {
      throw new HttpError(HTTP_STATUS.UNAUTHORIZED, 'unauthorized', 'Missing or invalid token', {
        'WWW-Authenticate': 'Bearer',
      });
    }
    const method = req.method ?? 'GET';
    if (method !== 'GET' && !isAllowedOrigin(req.headers.origin, host)) {
      throw new HttpError(HTTP_STATUS.FORBIDDEN, 'forbidden_origin', 'Origin not allowed');
    }
    const { handler, params, bodyLimit } = router.resolve(method, pathname);
    const result = await withBodyBudget(bodyLimit, async () => {
      assertBodyAllowed(req, { limit: bodyLimit });
      const body = await readJson(req, { limit: bodyLimit });
      return handler({ req, res, params, query: new URLSearchParams(search), body });
    });
    if (!result) {
      return;
    }
    if (result.body === undefined) {
      sendEmpty(res, result.status);
    } else {
      sendJson(res, result.status, result.body);
    }
  }

  const server = createServer({ requireHostHeader: false }, async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      res.setHeader(name, value);
    }
    try {
      await dispatch(req, res);
    } catch (err) {
      if (res.destroyed) {
        log.debug(`request aborted by the client: ${err instanceof Error ? err.message : err}`);
        return;
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof HttpError) {
        if (err.status === HTTP_STATUS.PAYLOAD_TOO_LARGE) {
          res.once('finish', () => req.destroy());
        }
        sendError(res, err);
        return;
      }
      log.error(`request failed: ${err instanceof Error ? err.message : err}`);
      log.debug(err instanceof Error ? (err.stack ?? '') : '');
      sendError(res, new HttpError(HTTP_STATUS.INTERNAL, 'internal', 'Internal server error'));
    }
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;

  return {
    server,

    /**
     * Resumes the sessions that were live when the server last stopped. One that cannot be resumed
     * is left out, and so drops from the list.
     * @param {boolean} enabled false starts with no session and forgets the list
     */
    async restore(enabled) {
      const entries = enabled ? await live.load() : [];
      let restored = 0;
      for (const { id, permissionMode, model, costUsd } of entries) {
        try {
          await manager.create({
            resume: id,
            permissionMode: config.permissionModes.includes(permissionMode)
              ? permissionMode
              : undefined,
            model,
            costUsd,
          });
          restored += 1;
        } catch (err) {
          log.warn(
            `session ${id.slice(0, SHORT_ID_CHARS)} not restored: ${err instanceof Error ? err.message : err}`,
          );
        }
      }
      if (entries.length > 0) {
        log.info(`restored ${restored} of ${entries.length} live sessions`);
      }
      live.release();
    },

    async close() {
      manager.closeAll();
      stream.closeAll();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await live.flush();
    },
  };
}
