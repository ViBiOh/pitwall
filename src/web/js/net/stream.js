import {
  BACKOFF_JITTER,
  BACKOFF_MS,
  HELLO_TIMEOUT_MS,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_UNAUTHORIZED,
  STALL_HEARTBEATS,
  STREAM_STABLE_MS,
} from '../constants.js';
import { createSseParser } from '../lib/sse-parser.js';

/** @typedef {import('../lib/sse-parser.js').SseFrame} SseFrame */
/** @typedef {'connecting'|'open'|'reconnecting'|'unauthorized'|'refused'} StreamState refused means the server holds all the streams it allows */
/**
 * @typedef {object} Timers
 * @property {(callback: () => void, millis: number) => ReturnType<typeof setTimeout>} setTimeout
 * @property {(handle: ReturnType<typeof setTimeout>) => void} clearTimeout
 * @property {() => number} random
 */

/** @type {Timers} */
const REAL_TIMERS = {
  setTimeout: (callback, millis) => setTimeout(callback, millis),
  clearTimeout: (handle) => clearTimeout(handle),
  random: () => Math.random(),
};

/**
 * @param {string} data
 * @returns {number|null}
 */
function heartbeatOf(data) {
  try {
    const { heartbeatMs } = JSON.parse(data);
    return Number.isFinite(heartbeatMs) && heartbeatMs > 0 ? heartbeatMs : null;
  } catch {
    return null;
  }
}

/**
 * @param {Response} response
 * @returns {Promise<string|null>}
 */
async function errorCodeOf(response) {
  try {
    /** @type {any} */
    const payload = await response.json();
    return typeof payload?.error?.code === 'string' ? payload.error.code : null;
  } catch {
    return null;
  }
}

/**
 * @param {object} options
 * @param {typeof fetch} options.fetch
 * @param {() => string|null} options.getToken
 * @param {string|null} options.sessionId
 * @param {boolean} [options.trace] also receive the activity trace, which needs a session
 * @param {string|null} [options.lastEventId]
 * @param {(frame: SseFrame) => void} options.onFrame
 * @param {(state: StreamState) => void} options.onState
 * @param {(error: unknown) => void} options.onError reports a failure; a frame handler failure does not stop reading
 * @param {Timers} [options.timers]
 * @returns {{close: () => void}}
 */
export function openStream({
  fetch: doFetch,
  getToken,
  sessionId,
  trace = false,
  lastEventId = null,
  onFrame,
  onState,
  onError,
  timers = REAL_TIMERS,
}) {
  const session = sessionId === null ? '' : `?session=${encodeURIComponent(sessionId)}`;
  const url = `/api/stream${session}${session !== '' && trace ? '&trace=1' : ''}`;
  let closed = false;
  let attempt = 0;
  let lastId = lastEventId;
  let stallMillis = HELLO_TIMEOUT_MS;
  /** @type {AbortController|null} */
  let controller = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let stallTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let retryTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let stableTimer = null;

  function clearStall() {
    if (stallTimer !== null) {
      timers.clearTimeout(stallTimer);
      stallTimer = null;
    }
  }

  function clearStable() {
    if (stableTimer !== null) {
      timers.clearTimeout(stableTimer);
      stableTimer = null;
    }
  }

  function armStall() {
    clearStall();
    stallTimer = timers.setTimeout(() => controller?.abort(), stallMillis);
  }

  function scheduleReconnect() {
    if (closed) {
      return;
    }
    const base = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    const jitter = 1 - BACKOFF_JITTER + timers.random() * 2 * BACKOFF_JITTER;
    attempt++;
    onState('reconnecting');
    retryTimer = timers.setTimeout(connect, Math.round(base * jitter));
  }

  /** @param {SseFrame} frame */
  function handleFrame(frame) {
    if (frame.event === 'hello') {
      const heartbeat = heartbeatOf(frame.data);
      stallMillis = heartbeat === null ? HELLO_TIMEOUT_MS : STALL_HEARTBEATS * heartbeat;
      armStall();
    }
    if (frame.event === 'event') {
      attempt = 0;
      if (frame.id) {
        lastId = frame.id;
      }
    }
    try {
      onFrame(frame);
    } catch (error) {
      onError(error);
    }
  }

  async function connect() {
    retryTimer = null;
    if (closed) {
      return;
    }
    if (attempt === 0) {
      onState('connecting');
    }
    const attemptController = new AbortController();
    controller = attemptController;
    /** @type {ReadableStreamDefaultReader<Uint8Array>|null} */
    let reader = null;
    /** @type {Record<string, string>} */
    const headers = {
      Authorization: `Bearer ${getToken() ?? ''}`,
      Accept: 'text/event-stream',
    };
    if (lastId) {
      headers['Last-Event-ID'] = lastId;
    }
    try {
      stallMillis = HELLO_TIMEOUT_MS;
      armStall();
      const response = await doFetch(url, { headers, signal: attemptController.signal });
      if (response.status === HTTP_UNAUTHORIZED) {
        closed = true;
        clearStall();
        onState('unauthorized');
        return;
      }
      if (
        response.status === HTTP_TOO_MANY_REQUESTS &&
        (await errorCodeOf(response)) === 'too_many_streams'
      ) {
        closed = true;
        clearStall();
        onState('refused');
        return;
      }
      if (!response.ok || !response.body) {
        throw new Error(`stream status ${response.status}`);
      }
      onState('open');
      stableTimer = timers.setTimeout(() => {
        stableTimer = null;
        attempt = 0;
      }, STREAM_STABLE_MS);
      const parser = createSseParser(handleFrame);
      const decoder = new TextDecoder();
      reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        armStall();
        parser.push(decoder.decode(value, { stream: true }));
      }
      parser.end();
    } catch (error) {
      if (!closed && !attemptController.signal.aborted) {
        onError(error);
      }
    }
    clearStall();
    clearStable();
    attemptController.abort();
    await reader?.cancel().catch(() => undefined);
    scheduleReconnect();
  }

  connect();

  return {
    close() {
      closed = true;
      clearStall();
      clearStable();
      if (retryTimer !== null) {
        timers.clearTimeout(retryTimer);
      }
      controller?.abort();
    },
  };
}
