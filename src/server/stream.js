import {
  HEARTBEAT_MS,
  LAST_EVENT_ID_RE,
  MAX_STREAMS,
  PROTOCOL_VERSION,
  SSE_RETRY_MS,
} from './constants.js';
import { DomainError } from './errors.js';
import { createSseWriter } from './sse.js';

/** @typedef {import('./session.js').LiveSession} LiveSession */
/** @typedef {ReturnType<typeof createSseWriter>} SseWriter */
/** @typedef {import('../protocol.js').StreamFrame} StreamFrame */

/**
 * @param {string | undefined} header
 * @param {import('./event-log.js').EventLog} log
 * @returns {number | null} the seq to resume after, or null when a reset is needed
 */
function resumePoint(header, log) {
  const match = LAST_EVENT_ID_RE.exec(header ?? '');
  if (!match || match[1] !== log.logId) {
    return null;
  }
  const seq = Number(match[2]);
  return seq <= log.lastSeq && seq >= log.evictedThrough ? seq : null;
}

/**
 * Replays the retained log, then forwards live frames, through the writer's queue: past its limit
 * the stream is cut.
 * The tasks, MCP and models snapshots and the trace ring follow the log replay on every connect.
 * None is numbered, so they never move the client's last event id.
 * The trace is sent only to clients that ask.
 * @param {LiveSession} session
 * @param {string | undefined} lastEventId
 * @param {SseWriter} writer
 * @param {{trace: boolean}} options
 * @returns {(() => unknown)[]} unsubscribers
 */
function follow(session, lastEventId, writer, { trace }) {
  const { log } = session;
  const { id: sessionId } = session;
  const resumeAfter = resumePoint(lastEventId, log);

  /**
   * @param {import('../protocol.js').SessionEvent} event
   * @returns {StreamFrame}
   */
  const eventFrame = (event) => ({
    id: `${log.logId}-${event.seq}`,
    event: 'event',
    data: event,
  });

  /** @type {StreamFrame[]} */
  const replay = (resumeAfter === null ? log.all() : log.since(resumeAfter)).map(eventFrame);
  if (resumeAfter === null) {
    replay.unshift({
      event: 'reset',
      data: { sessionId, logId: log.logId, trimmed: session.trimmed },
    });
  }
  replay.push(
    { event: 'tasks', data: { sessionId, tasks: session.tasks } },
    { event: 'mcp', data: { sessionId, servers: session.mcp.servers() } },
    { event: 'models', data: { sessionId, models: session.models } },
  );
  /**
   * @param {import('../protocol.js').TraceEntry} entry
   * @returns {StreamFrame}
   */
  const traceFrame = (entry) => ({ event: 'trace', data: { sessionId, entry } });
  if (trace) {
    replay.push(...session.trace.all().map(traceFrame));
  }
  writer.replay(replay);
  return [
    log.subscribe((event) => writer.enqueue(eventFrame(event))),
    session.onProgress((data) => writer.enqueue({ event: 'progress', data })),
    session.onTasks((tasks) => writer.enqueue({ event: 'tasks', data: { sessionId, tasks } })),
    session.mcp.onChange((servers) =>
      writer.enqueue({ event: 'mcp', data: { sessionId, servers } }),
    ),
    session.mcp.watch(),
    session.onModels((models) => writer.enqueue({ event: 'models', data: { sessionId, models } })),
    session.onGone(() => writer.enqueue({ event: 'session_gone', data: { sessionId } })),
    ...(trace ? [session.trace.subscribe((entry) => writer.enqueue(traceFrame(entry)))] : []),
  ];
}

/**
 * @param {object} deps
 * @param {ReturnType<typeof import('./session-manager.js').createSessionManager>} deps.manager
 * @param {string} deps.version
 * @param {string} deps.bootId
 */
export function createStreamHandler({ manager, version, bootId }) {
  /** @type {Set<{close: (graceful?: boolean) => void}>} */
  const streams = new Set();

  return {
    /**
     * @param {import('node:http').IncomingMessage} req
     * @param {import('node:http').ServerResponse} res
     * @param {{sessionId: string | null, trace: boolean}} query
     * @throws {DomainError} too_many_streams, before any SSE header is written
     */
    handle(req, res, { sessionId, trace }) {
      if (streams.size >= MAX_STREAMS) {
        throw new DomainError('too_many_streams', `At most ${MAX_STREAMS} streams are open`);
      }

      /** @type {(() => unknown)[]} */
      const cleanups = [];
      const stream = {
        /** @param {boolean} [graceful] */
        close(graceful = false) {
          if (!streams.delete(stream)) {
            return;
          }
          for (const cleanup of cleanups) {
            cleanup();
          }
          if (graceful) {
            writer.end();
          } else {
            writer.destroy();
          }
        },
      };
      const writer = createSseWriter(res, { onOverflow: () => stream.close() });
      streams.add(stream);
      res.once('close', () => stream.close());

      writer.write(`retry: ${SSE_RETRY_MS}\n\n`);
      writer.send({
        event: 'hello',
        data: { protocol: PROTOCOL_VERSION, version, bootId, heartbeatMs: HEARTBEAT_MS },
      });
      writer.send({ event: 'sessions', data: manager.snapshot() });
      cleanups.push(manager.onSummaries((data) => writer.send({ event: 'sessions', data })));

      const session = sessionId ? manager.get(sessionId) : undefined;
      if (sessionId && !session) {
        writer.send({ event: 'session_gone', data: { sessionId } });
      } else if (session) {
        const lastEventId = req.headers['last-event-id'];
        cleanups.push(
          manager.watch(session.id),
          ...follow(session, typeof lastEventId === 'string' ? lastEventId : undefined, writer, {
            trace,
          }),
        );
      }
    },

    closeAll() {
      for (const stream of [...streams]) {
        stream.close(true);
      }
    },
  };
}
