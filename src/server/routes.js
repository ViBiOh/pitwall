import { DomainError, HttpError } from './errors.js';
import { sendBytes } from './http.js';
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
import { HTTP_STATUS, MAX_ATTACHMENT_BODY_BYTES } from './constants.js';
import { createServerInfo } from './server-info.js';

/** @typedef {ReturnType<ReturnType<typeof import('./session-manager.js').createSessionManager>['get']>} LiveSession */

/**
 * @typedef {object} RequestContext
 * @property {import('node:http').IncomingMessage} req
 * @property {import('node:http').ServerResponse} res
 * @property {Record<string, string>} params
 * @property {URLSearchParams} query
 * @property {unknown} body
 */
/** @typedef {RequestContext & {session: NonNullable<LiveSession>}} Context session is the live session of `:id`, for a route that declares `session` */
/** @typedef {{status: number, body?: unknown} | undefined} Result */
/** @typedef {(ctx: RequestContext) => Promise<Result> | Result} Handler */
/**
 * A route of the router, with `session` for a session looked up before the body is validated
 * (`running` also needs the agent to be up) and `empty` for a body that must be absent or `{}`.
 * @typedef {import('./router.js').Route<(ctx: Context) => Promise<Result> | Result> & {session?: 'live' | 'running', empty?: boolean}} RouteSpec
 */

/** @param {unknown} [body] */
const reply = (body) => ({ status: HTTP_STATUS.OK, body });
/** @param {unknown} body */
const created = (body) => ({ status: HTTP_STATUS.CREATED, body });
/** @param {unknown} [body] */
const accepted = (body) => ({ status: HTTP_STATUS.ACCEPTED, body });
const noContent = () => ({ status: HTTP_STATUS.NO_CONTENT });

/**
 * @param {object} deps
 * @param {import('./config.js').AppConfig} deps.config
 * @param {string} deps.version
 * @param {ReturnType<typeof import('./session-manager.js').createSessionManager>} deps.manager
 * @param {ReturnType<typeof import('./history.js').createHistory>} deps.history
 * @param {ReturnType<typeof import('./cleanup.js').createCleanup>} deps.cleanup
 * @param {ReturnType<typeof import('./stream.js').createStreamHandler>} deps.stream
 * @param {import('../protocol.js').ThemeInfo[]} deps.themes
 * @param {import('../protocol.js').HarnessInfo[]} deps.harnesses the first one is the default
 * @returns {import('./router.js').Route<Handler>[]}
 */
export function createRoutes({
  config,
  version,
  manager,
  history,
  cleanup,
  stream,
  themes,
  harnesses,
}) {
  const { permissionModes } = config;
  const harnessIds = harnesses.map((harness) => harness.id);
  const serverInfo = createServerInfo({ config, version, themes, history, harnesses });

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

  /**
   * @param {string} sessionId
   * @returns {Promise<{live: LiveSession | undefined, transcript: import('./history.js').Transcript} | null>}
   */
  async function findSession(sessionId) {
    const live = manager.get(sessionId);
    if (live) {
      return {
        live,
        transcript: { harness: live.harness, id: live.transcriptId, cwd: live.cwd },
      };
    }
    const past = await history.getPast(sessionId);
    return past ? { live: undefined, transcript: past } : null;
  }

  /** @param {string} sessionId */
  async function resolveSession(sessionId) {
    const found = await findSession(sessionId);
    if (!found) {
      throw new DomainError('not_found', 'No such session');
    }
    return found;
  }

  const lookups = { live: requireSession, running: requireRunning };

  /** @type {RouteSpec[]} */
  const specs = [
    { method: 'GET', path: '/api/info', handler: async () => reply(await serverInfo()) },
    { method: 'GET', path: '/api/sessions', handler: () => reply(manager.snapshot()) },
    {
      method: 'POST',
      path: '/api/sessions',
      bodyLimit: MAX_ATTACHMENT_BODY_BYTES,
      handler: async ({ body }) => {
        const session = await manager.create(parseCreateSession(body, permissionModes, harnessIds));
        return created({ session: session.summary() });
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/messages',
      bodyLimit: MAX_ATTACHMENT_BODY_BYTES,
      session: 'live',
      handler: ({ session, body }) => {
        const { text, images, files, shell } = parseSendMessage(body);
        return accepted({ uuid: session.send(text, [...images, ...files], { shell }) });
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/interrupt',
      session: 'live',
      empty: true,
      handler: async ({ session }) => {
        await session.interrupt();
        return accepted({});
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/messages/:uuid/send-now',
      session: 'live',
      empty: true,
      handler: async ({ session, params }) => {
        await session.sendNow(params.uuid);
        return accepted({});
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/tasks/:taskId/stop',
      session: 'live',
      empty: true,
      handler: async ({ session, params }) => {
        await session.stopTask(params.taskId);
        return accepted({});
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/mode',
      session: 'live',
      handler: async ({ session, body }) => {
        const { permissionMode } = parseSetMode(body, permissionModes);
        return reply({ permissionMode: await session.setMode(permissionMode) });
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/model',
      session: 'live',
      handler: async ({ session, body }) => {
        const { model } = parseSetModel(body);
        return reply({ model: await session.setModel(model) });
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/effort',
      session: 'live',
      handler: async ({ session, body }) => {
        const { effort } = parseSetEffort(body);
        return reply({ effort: await session.setEffort(effort) });
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/permissions/:requestId',
      session: 'live',
      handler: ({ session, params, body }) => {
        session.broker.decide(params.requestId, parseDecision(body));
        return reply({});
      },
    },
    {
      method: 'GET',
      path: '/api/sessions/:id/mcp',
      session: 'running',
      handler: async ({ session }) => reply({ servers: await session.mcp.refresh() }),
    },
    {
      method: 'GET',
      path: '/api/sessions/:id/skills',
      session: 'running',
      handler: async ({ session }) => reply({ skills: await session.skills() }),
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/mcp/:name/reconnect',
      session: 'running',
      empty: true,
      handler: async ({ session, params }) =>
        reply({ servers: await session.mcp.reconnect(params.name) }),
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/mcp/:name/enabled',
      session: 'running',
      handler: async ({ session, params, body }) => {
        const { enabled } = parseEnabled(body);
        return reply({ servers: await session.mcp.setEnabled(params.name, enabled) });
      },
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/mcp/:name/auth',
      session: 'running',
      empty: true,
      handler: async ({ session, params }) => reply(await session.mcp.startAuth(params.name)),
    },
    {
      method: 'DELETE',
      path: '/api/sessions/:id/mcp/:name/auth',
      session: 'running',
      handler: async ({ session, params }) =>
        reply({ servers: await session.mcp.signOut(params.name) }),
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/mcp/:name/auth/callback',
      session: 'running',
      handler: async ({ session, params, body }) => {
        const { url } = parseCallback(body);
        return reply({ servers: await session.mcp.completeAuth(params.name, url) });
      },
    },
    {
      method: 'DELETE',
      path: '/api/sessions/:id',
      handler: ({ params, query }) => {
        if (!manager.close(params.id, { unstarted: parseCloseQuery(query) })) {
          throw new DomainError('not_found', 'No such live session');
        }
        return noContent();
      },
    },
    {
      method: 'GET',
      path: '/api/history',
      handler: async ({ query }) => {
        const page = parseHistoryQuery(query);
        return reply(await history.listPast({ ...page, exclude: manager.ids() }));
      },
    },
    {
      method: 'GET',
      path: '/api/history/:id',
      handler: async ({ params }) => {
        const session = await history.requirePast(params.id);
        const { events, trimmed } = await history.loadHistoryEvents(session);
        return reply({ session, events, trimmed });
      },
    },
    {
      method: 'GET',
      path: '/api/history/:id/images/:uuid/:index',
      handler: async ({ res, params }) => {
        const found = await findSession(params.id);
        const image = found
          ? await history.loadImage(found.transcript, params.uuid, Number(params.index))
          : null;
        if (!image) {
          throw new DomainError('not_found', 'No such image');
        }
        sendBytes(res, image.mediaType, image.bytes);
        return undefined;
      },
    },
    {
      method: 'DELETE',
      path: '/api/history/:id',
      handler: async ({ params, query }) => {
        await cleanup.remove(params.id, { force: parseForceQuery(query) });
        return noContent();
      },
    },
    {
      method: 'POST',
      path: '/api/history/:id/archive',
      handler: async ({ params, body }) => {
        const { archived, force } = parseArchive(body);
        await cleanup.archive(params.id, archived, { force });
        return reply({});
      },
    },
    {
      method: 'POST',
      path: '/api/history/:id/title',
      handler: async ({ params, body }) => {
        const { live } = await resolveSession(params.id);
        const { title } = parseRename(body);
        await (live ? live.rename(title) : cleanup.rename(params.id, title));
        return reply({ title });
      },
    },
    {
      method: 'POST',
      path: '/api/history/:id/fork',
      handler: async ({ params, body }) => {
        const { transcript } = await resolveSession(params.id);
        const { upToMessageId } = parseFork(body);
        return reply({ sessionId: await history.fork(transcript, upToMessageId) });
      },
    },
    {
      method: 'POST',
      path: '/api/history/cleanup',
      handler: async ({ body }) => reply(await cleanup.run(parseCleanup(body))),
    },
    {
      method: 'GET',
      path: '/api/stream',
      handler: ({ req, res, query }) => {
        stream.handle(req, res, parseStreamQuery(query));
        return undefined;
      },
    },
  ];

  return specs.map(({ method, path, bodyLimit, session, empty, handler }) => ({
    method,
    path,
    bodyLimit,
    handler: withHttpErrors(async (ctx) => {
      const live = session && lookups[session](ctx.params.id);
      if (empty) {
        parseEmpty(ctx.body);
      }
      return handler({ ...ctx, session: /** @type {Context['session']} */ (live) });
    }),
  }));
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
