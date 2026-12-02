/**
 * @param {AbortSignal} [signal]
 */
export function controlledStream(signal) {
  /** @type {ReadableStreamDefaultController<Uint8Array>} */
  let controller;
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(streamController) {
      controller = streamController;
    },
  });
  signal?.addEventListener('abort', () => {
    try {
      controller.error(new DOMException('aborted', 'AbortError'));
    } catch {
      // already closed
    }
  });
  return {
    body,
    push: (/** @type {string} */ text) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

export function createFakeTimers() {
  let nextTimerId = 1;
  /** @type {Map<number, {callback: () => void, millis: number}>} */
  const pending = new Map();
  return {
    timers: {
      setTimeout: (/** @type {() => void} */ callback, /** @type {number} */ millis) => {
        const timerId = nextTimerId++;
        pending.set(timerId, { callback, millis });
        return /** @type {any} */ (timerId);
      },
      clearTimeout: (/** @type {any} */ timerId) => {
        pending.delete(timerId);
      },
      random: () => 0.5,
    },
    /** @param {(millis: number) => boolean} [match] */
    pending: (match = () => true) =>
      [...pending.entries()].filter(([, timer]) => match(timer.millis)),
    /** @param {(millis: number) => boolean} match */
    fire(match) {
      const [entry] = [...pending.entries()].filter(([, timer]) => match(timer.millis));
      if (!entry) {
        throw new Error('no matching timer');
      }
      pending.delete(entry[0]);
      entry[1].callback();
      return entry[1].millis;
    },
  };
}

export { settle } from '../../helpers/wait.js';

/**
 * @param {(url: string, init: RequestInit) => Promise<Response>} handler
 * @returns {typeof fetch}
 */
export function asFetch(handler) {
  return /** @type {typeof fetch} */ (/** @type {unknown} */ (handler));
}
