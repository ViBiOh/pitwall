import { once } from 'node:events';
import { HEARTBEAT_MS, HTTP_STATUS, SSE_DRAIN_TIMEOUT_MS, SSE_MAX_BUFFERED } from './constants.js';

/**
 * @param {{id?: string, event: string, data: unknown}} frame
 * @returns {string}
 */
export function formatSse({ id: eventId, event, data }) {
  const idLine = eventId === undefined ? '' : `id: ${eventId}\n`;
  return `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {{heartbeatMs?: number, maxBuffered?: number, drainTimeoutMs?: number}} [options]
 */
export function createSseWriter(
  res,
  {
    heartbeatMs = HEARTBEAT_MS,
    maxBuffered = SSE_MAX_BUFFERED,
    drainTimeoutMs = SSE_DRAIN_TIMEOUT_MS,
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

  const timer = setInterval(() => write(': ping\n\n'), heartbeatMs);
  res.once('close', () => clearInterval(timer));

  return {
    write,
    writeAndDrain,
    /** @param {Parameters<typeof formatSse>[0]} frame */
    send: (frame) => write(formatSse(frame)),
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
