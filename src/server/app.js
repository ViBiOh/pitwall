import { createServer } from 'node:http';
import {
  HEADERS_TIMEOUT_MS,
  HTTP_STATUS,
  LARGE_BODY_RETRY_SECONDS,
  MAX_BODY_BYTES,
  MAX_CONCURRENT_LARGE_BODIES,
  REQUEST_TIMEOUT_MS,
} from './constants.js';
import {
  errorMessage,
  forbiddenHost,
  forbiddenOrigin,
  HttpError,
  internalError,
  methodNotAllowed,
  notFound,
  rateLimited,
  unauthorized,
} from './errors.js';
import { readJsonBody, sendEmpty, sendError, sendJson } from './http.js';
import { createLogin } from './login.js';
import { createScrubber, secretValuesOf } from './scrub.js';
import { SECURITY_HEADERS, isAllowedHost, isAllowedOrigin } from './security.js';
import { createServices } from './services.js';
import { pickVariant } from './static.js';
import { isAuthorized } from './token.js';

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
 * @param {object} deps
 * @param {import('./config.js').AppConfig} deps.config
 * @param {import('./sdk.js').Agent} deps.agent
 * @param {Record<string, string | undefined>} deps.env
 * @param {string} deps.version
 * @param {string} deps.token
 * @param {Map<string, import('./static.js').StaticFile>} deps.files
 * @param {import('../protocol.js').ThemeInfo[]} [deps.themes]
 * @param {import('./log.js').Logger} deps.log
 * @param {() => number} [deps.now]
 * @param {import('./host-browser.js').OpenUrl | null} [deps.openUrl] opens MCP sign in pages on the host
 * @param {import('./shell.js').CreateShellRunner} [deps.createShell] runs the `!` commands of a session
 * @param {number} [deps.restoreSettleMs] the wait after the first restored session, before the others
 * @param {number} [deps.unstartedIdleMs] how long a session nothing was sent to lives without a stream following it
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
  createShell,
  restoreSettleMs,
  unstartedIdleMs,
}) {
  const secrets = [token, ...secretValuesOf(env)];
  const scrub = createScrubber(secrets);
  const { live, manager, stream, router } = createServices({
    config,
    agent,
    env,
    version,
    secrets,
    themes,
    log,
    now,
    openUrl,
    createShell,
    restoreSettleMs,
    unstartedIdleMs,
  });
  const login = createLogin({ stateDir: config.stateDir, token, now });
  let largeBodies = 0;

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
      throw rateLimited(
        LARGE_BODY_RETRY_SECONDS,
        'Too many large uploads at once; try again in a moment',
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
      throw methodNotAllowed('GET');
    }
    const file = files.get(pathname);
    if (!file) {
      throw notFound();
    }
    const { encoding, body } = pickVariant(file, req.headers['accept-encoding']);
    res.writeHead(HTTP_STATUS.OK, {
      Vary: 'Accept-Encoding',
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
      throw forbiddenHost();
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
      throw unauthorized();
    }
    const method = req.method ?? 'GET';
    if (method !== 'GET' && !isAllowedOrigin(req.headers.origin, host)) {
      throw forbiddenOrigin();
    }
    const { handler, params, bodyLimit } = router.resolve(method, pathname);
    const result = await withBodyBudget(bodyLimit, async () => {
      const body = await readJsonBody(req, { limit: bodyLimit });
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
        log.debug(`request aborted by the client: ${errorMessage(err)}`);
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
      log.error(`request failed: ${scrub(errorMessage(err))}`);
      log.debug(scrub(err instanceof Error ? (err.stack ?? '') : ''));
      sendError(res, internalError());
    }
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;

  return {
    server,

    /** @param {boolean} enabled false starts with no session and forgets the list */
    async restore(enabled) {
      const entries = enabled ? await live.load() : [];
      if (await manager.restore(entries, config.permissionModes)) {
        live.release();
      }
    },

    scrub,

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
