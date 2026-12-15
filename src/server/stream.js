import {
  HEARTBEAT_MS,
  LAST_EVENT_ID_RE,
  MAX_STREAMS,
  PROTOCOL_VERSION,
  SSE_MAX_BUFFERED,
  SSE_RETRY_MS,
} from './constants.js';
import { DomainError } from './errors.js';
import { formatSse, createSseWriter } from './sse.js';

/** @typedef {import('./session.js').LiveSession} LiveSession */
/** @typedef {ReturnType<typeof createSseWriter>} SseWriter */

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
 * Replays the retained log, then forwards live frames, one write at a time and in order, waiting
 * for the socket to drain. Frames that pile up behind a slow client are bounded: past the limit
 * the stream is cut and the client replays from its last event id when it reconnects.
 * The tasks, MCP and models snapshots and the trace ring follow the log replay on every connect.
 * None is numbered, so they never move the client's last event id; the trace is sent only to
 * clients that ask.
 * @param {LiveSession} session
 * @param {string | undefined} lastEventId
 * @param {SseWriter} writer
 * @param {{trace: boolean, onOverflow: () => void}} options
 * @returns {(() => unknown)[]} unsubscribers
 */
function follow(session, lastEventId, writer, { trace, onOverflow }) {
  const { log } = session;
  const { id: sessionId } = session;
  const resumeAfter = resumePoint(lastEventId, log);

  /** @param {import('../protocol.js').SessionEvent} event */
  const eventFrame = (event) => ({
    id: `${log.logId}-${event.seq}`,
    event: 'event',
    data: event,
  });

  /** @type {Parameters<typeof formatSse>[0][]} */
  let replay = (resumeAfter === null ? log.all() : log.since(resumeAfter)).map(eventFrame);
  if (resumeAfter === null) {
    replay.unshift({
      id: undefined,
      event: 'reset',
      data: { sessionId, logId: log.logId, trimmed: session.trimmed },
    });
  }
  replay.push(
    { event: 'tasks', data: { sessionId, tasks: session.tasks } },
    { event: 'mcp', data: { sessionId, servers: session.mcp.servers() } },
    { event: 'models', data: { sessionId, models: session.models } },
  );
  /** @param {import('../protocol.js').TraceEntry} entry */
  const traceFrame = (entry) => ({ event: 'trace', data: { sessionId, entry } });
  if (trace) {
    replay.push(...session.trace.all().map(traceFrame));
  }
  let replayIndex = 0;
  /** @type {string[]} */
  const live = [];
  let liveBytes = 0;
  let pumping = false;

  async function pump() {
    if (pumping) {
      return;
    }
    pumping = true;
    try {
      for (;;) {
        let chunk;
        if (replayIndex < replay.length) {
          chunk = formatSse(replay[replayIndex]);
          replayIndex += 1;
        } else {
          if (replay.length > 0) {
            replay = [];
            replayIndex = 0;
          }
          chunk = live.shift();
          if (chunk === undefined) {
            return;
          }
          liveBytes -= Buffer.byteLength(chunk);
        }
        if (!(await writer.writeAndDrain(chunk))) {
          return;
        }
      }
    } finally {
      pumping = false;
    }
  }

  /** @param {Parameters<typeof formatSse>[0]} frame */
  function enqueue(frame) {
    const chunk = formatSse(frame);
    live.push(chunk);
    liveBytes += Buffer.byteLength(chunk);
    // A lone frame above the limit is let through: cutting the stream would only replay it again.
    if (live.length > 1 && liveBytes > SSE_MAX_BUFFERED) {
      onOverflow();
      return;
    }
    void pump();
  }

  void pump();
  return [
    log.subscribe((event) => enqueue(eventFrame(event))),
    session.onProgress((data) => enqueue({ event: 'progress', data })),
    session.onTasks((tasks) => enqueue({ event: 'tasks', data: { sessionId, tasks } })),
    session.mcp.onChange((servers) => enqueue({ event: 'mcp', data: { sessionId, servers } })),
    session.mcp.watch(),
    session.onModels((models) => enqueue({ event: 'models', data: { sessionId, models } })),
    session.onGone(() => enqueue({ event: 'session_gone', data: { sessionId } })),
    ...(trace ? [session.trace.subscribe((entry) => enqueue(traceFrame(entry)))] : []),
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

      const writer = createSseWriter(res);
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
            onOverflow: () => stream.close(),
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
