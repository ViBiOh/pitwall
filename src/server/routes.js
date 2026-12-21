import { DomainError } from './errors.js';
import { HttpError, sendBytes } from './http.js';
import {
  parseArchive,
  parseCallback,
  parseCleanup,
  parseCloseQuery,
  parseCreateSession,
  parseDecision,
  parseEmpty,
  parseEnabled,
  parseForceQuery,
  parseFork,
  parseHistoryQuery,
  parseRename,
  parseSendMessage,
  parseSetMode,
  parseSetEffort,
  parseSetModel,
  parseStreamQuery,
} from './validate.js';
import {
  CLEANUP_MAX_SESSIONS,
  FILE_EXTENSIONS,
  HTTP_STATUS,
  MAX_BODY_BYTES,
  MAX_ATTACHMENT_BODY_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_PROMPT_CHARS,
  MAX_SESSIONS,
  TITLE_MAX_CHARS,
  TRACE_MAX_ENTRIES,
} from './constants.js';
import { IMAGE_MEDIA_TYPES } from './images.js';

/**
 * @typedef {object} Context
 * @property {import('node:http').IncomingMessage} req
 * @property {import('node:http').ServerResponse} res
 * @property {Record<string, string>} params
 * @property {URLSearchParams} query
 * @property {unknown} body
 */
/** @typedef {(ctx: Context) => Promise<{status: number, body?: unknown} | undefined> | {status: number, body?: unknown} | undefined} Handler */

/**
 * @param {object} deps
 * @param {{root: string, cwd: string, host: string, name: string, remote: boolean | null, favorites: import('../protocol.js').ServerInfo['favorites'], permissionModes: import('../protocol.js').PermissionMode[], permissionMode: import('../protocol.js').PermissionMode, effort: import('../protocol.js').EffortLevel}} deps.config
 * @param {string} deps.version
 * @param {ReturnType<typeof import('./session-manager.js').createSessionManager>} deps.manager
 * @param {ReturnType<typeof import('./history.js').createHistory>} deps.history
 * @param {ReturnType<typeof import('./cleanup.js').createCleanup>} deps.cleanup
 * @param {ReturnType<typeof import('./stream.js').createStreamHandler>} deps.stream
 * @param {import('../protocol.js').ThemeInfo[]} deps.themes
 * @returns {import('./router.js').Route<Handler>[]}
 */
export function createRoutes({ config, version, manager, history, cleanup, stream, themes }) {
  const { permissionModes, favorites } = config;
  const favoritePaths = new Set(favorites.map((favorite) => favorite.path));
  const info = {
    version,
    host: config.host,
    name: config.name,
    remote: config.remote,
    platform: process.platform,
    root: config.root,
    defaultCwd: config.cwd,
    favorites,
    permissionModes,
    defaultPermissionMode: config.permissionMode,
    defaultEffort: config.effort,
    limits: {
      maxPromptChars: MAX_PROMPT_CHARS,
      maxSessions: MAX_SESSIONS,
      maxImages: MAX_IMAGES,
      maxImageBytes: MAX_IMAGE_BYTES,
      imageMediaTypes: IMAGE_MEDIA_TYPES,
      maxFiles: MAX_FILES,
      maxFileBytes: MAX_FILE_BYTES,
      fileExtensions: FILE_EXTENSIONS,
      traceMaxEntries: TRACE_MAX_ENTRIES,
      cleanupMaxSessions: CLEANUP_MAX_SESSIONS,
      maxTitleChars: TITLE_MAX_CHARS,
    },
    themes,
  };

  /** @param {string} sessionId */
  function requireSession(sessionId) {
    const session = manager.get(sessionId);
    if (!session) {
      throw new DomainError('not_found', 'No such live session');
    }
    return session;
  }

  /** @param {string} sessionId */
  function requireRunning(sessionId) {
    const session = requireSession(sessionId);
    session.assertLive();
    return session;
  }

  /** @type {import('./router.js').Route<Handler>[]} */
  const routes = [
    [
      'GET',
      '/api/info',
      async () => ({
        status: HTTP_STATUS.OK,
        body: { ...info, projects: await history.recentProjects(favoritePaths) },
      }),
      MAX_BODY_BYTES,
    ],
    [
      'GET',
      '/api/sessions',
      () => ({ status: HTTP_STATUS.OK, body: manager.snapshot() }),
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions',
      async ({ body }) => {
        const session = await manager.create(parseCreateSession(body, permissionModes));
        return { status: HTTP_STATUS.CREATED, body: { session: session.summary() } };
      },
      MAX_ATTACHMENT_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/messages',
      ({ params, body }) => {
        const session = requireSession(params.id);
        const { text, images, files, shell } = parseSendMessage(body);
        return {
          status: HTTP_STATUS.ACCEPTED,
          body: { uuid: session.send(text, [...images, ...files], { shell }) },
        };
      },
      MAX_ATTACHMENT_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/interrupt',
      async ({ params, body }) => {
        const session = requireSession(params.id);
        parseEmpty(body);
        await session.interrupt();
        return { status: HTTP_STATUS.ACCEPTED, body: {} };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/tasks/:taskId/stop',
      async ({ params, body }) => {
        const session = requireSession(params.id);
        parseEmpty(body);
        await session.stopTask(params.taskId);
        return { status: HTTP_STATUS.ACCEPTED, body: {} };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/mode',
      async ({ params, body }) => {
        const session = requireSession(params.id);
        const { permissionMode } = parseSetMode(body, permissionModes);
        return {
          status: HTTP_STATUS.OK,
          body: { permissionMode: await session.setMode(permissionMode) },
        };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/model',
      async ({ params, body }) => {
        const session = requireSession(params.id);
        const { model } = parseSetModel(body);
        return { status: HTTP_STATUS.OK, body: { model: await session.setModel(model) } };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/effort',
      async ({ params, body }) => {
        const session = requireSession(params.id);
        const { effort } = parseSetEffort(body);
        return { status: HTTP_STATUS.OK, body: { effort: await session.setEffort(effort) } };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/permissions/:requestId',
      ({ params, body }) => {
        const session = requireSession(params.id);
        session.broker.decide(params.requestId, parseDecision(body));
        return { status: HTTP_STATUS.OK, body: {} };
      },
      MAX_BODY_BYTES,
    ],
    [
      'GET',
      '/api/sessions/:id/mcp',
      async ({ params }) => ({
        status: HTTP_STATUS.OK,
        body: { servers: await requireRunning(params.id).mcp.refresh() },
      }),
      MAX_BODY_BYTES,
    ],
    [
      'GET',
      '/api/sessions/:id/skills',
      async ({ params }) => ({
        status: HTTP_STATUS.OK,
        body: { skills: await requireRunning(params.id).skills() },
      }),
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/mcp/:name/reconnect',
      async ({ params, body }) => {
        const session = requireRunning(params.id);
        parseEmpty(body);
        return {
          status: HTTP_STATUS.OK,
          body: { servers: await session.mcp.reconnect(params.name) },
        };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/mcp/:name/enabled',
      async ({ params, body }) => {
        const session = requireRunning(params.id);
        const { enabled } = parseEnabled(body);
        return {
          status: HTTP_STATUS.OK,
          body: { servers: await session.mcp.setEnabled(params.name, enabled) },
        };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/mcp/:name/auth',
      async ({ params, body }) => {
        const session = requireRunning(params.id);
        parseEmpty(body);
        return { status: HTTP_STATUS.OK, body: await session.mcp.startAuth(params.name) };
      },
      MAX_BODY_BYTES,
    ],
    [
      'DELETE',
      '/api/sessions/:id/mcp/:name/auth',
      async ({ params }) => ({
        status: HTTP_STATUS.OK,
        body: { servers: await requireRunning(params.id).mcp.signOut(params.name) },
      }),
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/sessions/:id/mcp/:name/auth/callback',
      async ({ params, body }) => {
        const session = requireRunning(params.id);
        const { url } = parseCallback(body);
        return {
          status: HTTP_STATUS.OK,
          body: { servers: await session.mcp.completeAuth(params.name, url) },
        };
      },
      MAX_BODY_BYTES,
    ],
    [
      'DELETE',
      '/api/sessions/:id',
      ({ params, query }) => {
        if (!manager.close(params.id, { unstarted: parseCloseQuery(query) })) {
          throw new DomainError('not_found', 'No such live session');
        }
        return { status: HTTP_STATUS.NO_CONTENT };
      },
      MAX_BODY_BYTES,
    ],
    [
      'GET',
      '/api/history',
      async ({ query }) => {
        const page = parseHistoryQuery(query);
        return {
          status: HTTP_STATUS.OK,
          body: await history.listPast({ ...page, exclude: manager.ids() }),
        };
      },
      MAX_BODY_BYTES,
    ],
    [
      'GET',
      '/api/history/:id',
      async ({ params }) => {
        const session = await history.getPast(params.id);
        if (!session) {
          throw new DomainError('not_found', 'No such session');
        }
        const { events, trimmed } = await history.loadHistoryEvents(params.id, session.cwd);
        return { status: HTTP_STATUS.OK, body: { session, events, trimmed } };
      },
      MAX_BODY_BYTES,
    ],
    [
      'GET',
      '/api/history/:id/images/:uuid/:index',
      async ({ res, params }) => {
        const dir = manager.get(params.id)?.cwd ?? (await history.getPast(params.id))?.cwd;
        const image =
          dir === undefined
            ? null
            : await history.loadImage(params.id, dir, params.uuid, Number(params.index));
        if (!image) {
          throw new DomainError('not_found', 'No such image');
        }
        sendBytes(res, image.mediaType, image.bytes);
        return undefined;
      },
      MAX_BODY_BYTES,
    ],
    [
      'DELETE',
      '/api/history/:id',
      async ({ params, query }) => {
        await cleanup.remove(params.id, { force: parseForceQuery(query) });
        return { status: HTTP_STATUS.NO_CONTENT };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/history/:id/archive',
      async ({ params, body }) => {
        const { archived, force } = parseArchive(body);
        await cleanup.archive(params.id, archived, { force });
        return { status: HTTP_STATUS.OK, body: {} };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/history/:id/title',
      async ({ params, body }) => {
        const { title } = parseRename(body);
        const live = manager.get(params.id);
        if (live) {
          await live.rename(title);
        } else {
          await cleanup.rename(params.id, title);
        }
        return { status: HTTP_STATUS.OK, body: { title } };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/history/:id/fork',
      async ({ params, body }) => {
        const { upToMessageId } = parseFork(body);
        const live = manager.get(params.id);
        const source = live
          ? { id: live.transcriptId, cwd: live.cwd }
          : await history.getPast(params.id);
        if (!source) {
          throw new DomainError('not_found', 'No such session');
        }
        const sessionId = await history.fork(source.id, source.cwd, upToMessageId);
        return { status: HTTP_STATUS.OK, body: { sessionId } };
      },
      MAX_BODY_BYTES,
    ],
    [
      'POST',
      '/api/history/cleanup',
      async ({ body }) => ({ status: HTTP_STATUS.OK, body: await cleanup.run(parseCleanup(body)) }),
      MAX_BODY_BYTES,
    ],
    [
      'GET',
      '/api/stream',
      ({ req, res, query }) => {
        stream.handle(req, res, parseStreamQuery(query));
        return undefined;
      },
      MAX_BODY_BYTES,
    ],
  ];
  return routes.map(([method, pattern, handler, bodyLimit]) => [
    method,
    pattern,
    withHttpErrors(handler),
    bodyLimit,
  ]);
}

/**
 * The session layer raises domain errors; only here do they become HTTP statuses.
 * @param {Handler} handler
 * @returns {Handler}
 */
function withHttpErrors(handler) {
  return async (ctx) => {
    try {
      return await handler(ctx);
    } catch (err) {
      if (err instanceof DomainError) {
        throw new HttpError(
          err.status,
          err.code,
          err.message,
          err.retryAfterSeconds === undefined
            ? {}
            : { 'Retry-After': String(err.retryAfterSeconds) },
        );
      }
      throw err;
    }
  };
}
