import { once } from 'node:events';
import { HEARTBEAT_MS, HTTP_STATUS, SSE_DRAIN_TIMEOUT_MS, SSE_MAX_BUFFERED } from './constants.js';

/** @typedef {import('../protocol.js').StreamFrame} StreamFrame */

/**
 * @param {StreamFrame} frame
 * @returns {string}
 */
export function formatSse({ id: eventId, event, data }) {
  const idLine = eventId === undefined ? '' : `id: ${eventId}\n`;
  return `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Frames given to `replay` and `enqueue` go out one write at a time and in order, waiting for the
 * socket to drain. The replay backlog is only bounded by the drain timeout. Live frames that pile
 * up behind a slow client are bounded by `maxBuffered`: past it `onOverflow` is called and
 * nothing more is queued, so the client replays from its last event id when it reconnects.
 * @param {import('node:http').ServerResponse} res
 * @param {{heartbeatMs?: number, maxBuffered?: number, drainTimeoutMs?: number, onOverflow?: () => void}} [options]
 */
export function createSseWriter(
  res,
  {
    heartbeatMs = HEARTBEAT_MS,
    maxBuffered = SSE_MAX_BUFFERED,
    drainTimeoutMs = SSE_DRAIN_TIMEOUT_MS,
    onOverflow = () => {},
  } = {},
) {
  res.writeHead(HTTP_STATUS.OK, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  let draining = 0;

  /** @param {string} chunk */
  function write(chunk) {
    if (res.destroyed) {
      return;
    }
    res.write(chunk);
    // While a drain wait is in flight the buffer holds its large chunk; the drain timeout bounds it.
    if (draining === 0 && res.writableLength > maxBuffered) {
      res.destroy();
    }
  }

  /**
   * Waits for the socket to drain instead of buffering, so a log larger than the buffer limit
   * can still be replayed to a client that reads at its own pace.
   * @param {string} chunk
   * @returns {Promise<boolean>} false when the response is gone
   */
  async function writeAndDrain(chunk) {
    if (res.destroyed) {
      return false;
    }
    if (res.write(chunk)) {
      return true;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), drainTimeoutMs);
    draining += 1;
    try {
      await Promise.race([
        once(res, 'drain', { signal: controller.signal }),
        once(res, 'close', { signal: controller.signal }),
      ]);
    } catch {
      res.destroy();
    } finally {
      draining -= 1;
      clearTimeout(timer);
      controller.abort();
    }
    return !res.destroyed;
  }

  /** @type {string[]} */
  let backlog = [];
  let backlogIndex = 0;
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
        if (backlogIndex < backlog.length) {
          chunk = backlog[backlogIndex];
          backlogIndex += 1;
        } else {
          if (backlog.length > 0) {
            backlog = [];
            backlogIndex = 0;
          }
          chunk = live.shift();
          if (chunk === undefined) {
            return;
          }
          liveBytes -= Buffer.byteLength(chunk);
        }
        if (!(await writeAndDrain(chunk))) {
          return;
        }
      }
    } finally {
      pumping = false;
    }
  }

  const timer = setInterval(() => write(': ping\n\n'), heartbeatMs);
  res.once('close', () => clearInterval(timer));

  return {
    write,
    writeAndDrain,
    /** @param {StreamFrame} frame */
    send: (frame) => write(formatSse(frame)),
    /** @param {StreamFrame[]} frames sent before every frame that `enqueue` takes */
    replay(frames) {
      backlog.push(...frames.map(formatSse));
      void pump();
    },
    /** @param {StreamFrame} frame */
    enqueue(frame) {
      const chunk = formatSse(frame);
      live.push(chunk);
      liveBytes += Buffer.byteLength(chunk);
      // A lone frame above the limit is let through: cutting the stream would only replay it again.
      if (live.length > 1 && liveBytes > maxBuffered) {
        onOverflow();
        return;
      }
      void pump();
    },
    end() {
      clearInterval(timer);
      res.end();
    },
    destroy() {
      clearInterval(timer);
      res.destroy();
    },
  };
}
