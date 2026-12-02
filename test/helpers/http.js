import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';

export const LOCAL_HOST = 'localhost:33044';

/**
 * @param {string} socketPath
 * @param {object} [options]
 * @param {string} [options.method]
 * @param {string} [options.path]
 * @param {Record<string, string | undefined>} [options.headers]
 * @param {string} [options.token]
 * @param {string | null} [options.origin] null omits the header
 * @param {unknown} [options.json]
 * @param {string | Buffer} [options.raw]
 * @param {boolean} [options.setHost]
 * @returns {Promise<{status: number, headers: import('node:http').IncomingHttpHeaders, body: Buffer, text: string, json: any}>}
 */
export function request(
  socketPath,
  { method = 'GET', path = '/', headers = {}, token, origin, json, raw, setHost = true } = {},
) {
  const payload = json === undefined ? raw : JSON.stringify(json);
  const allHeaders = {
    ...(setHost && { Host: LOCAL_HOST }),
    ...(token && { Authorization: `Bearer ${token}` }),
    ...(method !== 'GET' && origin !== null && { Origin: origin ?? `http://${LOCAL_HOST}` }),
    ...(json !== undefined && { 'Content-Type': 'application/json' }),
    ...headers,
  };
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { socketPath, method, path, headers: allHeaders, setHost: false },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          const text = body.toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            text,
            get json() {
              return text ? JSON.parse(text) : undefined;
            },
          });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

/** @typedef {{id?: string, event?: string, data?: any, comment?: string, retry?: string}} SseFrame */
/**
 * @typedef {object} SseClient
 * @property {number | undefined} status
 * @property {import('node:http').IncomingHttpHeaders} headers
 * @property {() => Promise<SseFrame>} next
 * @property {(name: string) => Promise<SseFrame>} nextEvent
 * @property {(predicate: (frame: SseFrame) => boolean) => Promise<SseFrame>} nextWhere  skips frames until one matches
 * @property {(count: number) => Promise<SseFrame[]>} take
 * @property {() => SseFrame[]} pending
 * @property {() => boolean} isClosed
 * @property {() => void} close
 */

/**
 * @param {string} block
 * @returns {SseFrame}
 */
function parseFrame(block) {
  /** @type {Record<string, any>} */
  const frame = {};
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) {
      frame.comment = line.slice(1).trim();
    } else if (line.startsWith('data: ')) {
      frame.data = JSON.parse(line.slice(6));
    } else {
      const [name, ...rest] = line.split(': ');
      frame[name] = rest.join(': ');
    }
  }
  return frame;
}

/**
 * @param {string} socketPath
 * @param {{path?: string, token: string, headers?: Record<string, string>}} options
 * @returns {Promise<SseClient>}
 */
export function openSse(socketPath, { path = '/api/stream', token, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        path,
        setHost: false,
        headers: { Host: LOCAL_HOST, Authorization: `Bearer ${token}`, ...headers },
      },
      (res) => {
        res.setEncoding('utf8');
        /** @type {ReturnType<typeof parseFrame>[]} */
        const queue = [];
        /** @type {((frame: ReturnType<typeof parseFrame>) => void)[]} */
        const waiters = [];
        let buffer = '';
        let closed = false;
        res.on('data', (chunk) => {
          buffer += chunk;
          for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
            const frame = parseFrame(buffer.slice(0, end));
            buffer = buffer.slice(end + 2);
            const waiter = waiters.shift();
            if (waiter) {
              waiter(frame);
            } else {
              queue.push(frame);
            }
          }
        });
        res.on('close', () => {
          closed = true;
        });

        const next = () => {
          const ready = queue.shift();
          if (ready) {
            return Promise.resolve(ready);
          }
          return new Promise((resolveFrame) => {
            waiters.push(resolveFrame);
          });
        };

        resolve({
          status: res.statusCode,
          headers: res.headers,
          next,
          /** @param {string} name */
          async nextEvent(name) {
            for (;;) {
              const frame = /** @type {any} */ (await next());
              if (frame.event === name) {
                return frame;
              }
            }
          },
          /** @param {(frame: SseFrame) => boolean} predicate */
          async nextWhere(predicate) {
            for (;;) {
              const frame = await next();
              if (predicate(frame)) {
                return frame;
              }
            }
          },
          /** @param {number} count */
          async take(count) {
            const frames = [];
            while (frames.length < count) {
              frames.push(await next());
            }
            return frames;
          },
          pending: () => queue.splice(0),
          isClosed: () => closed,
          close: () => req.destroy(),
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/**
 * Sends raw bytes and reads until the server closes the connection; write errors are ignored
 * because the server may hang up on an oversized body while it is still being sent.
 * @param {string} socketPath
 * @param {(string | Buffer)[]} parts
 * @returns {Promise<{status: number, headers: Record<string, string>, body: string}>}
 */
export function rawExchange(socketPath, parts) {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    let received = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      received += chunk;
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      const [head, ...rest] = received.split('\r\n\r\n');
      const [statusLine, ...lines] = head.split('\r\n');
      const headers = Object.fromEntries(
        lines.map((line) => [
          line.slice(0, line.indexOf(':')).toLowerCase(),
          line.slice(line.indexOf(':') + 2),
        ]),
      );
      resolve({ status: Number(statusLine.split(' ')[1]), headers, body: rest.join('\r\n\r\n') });
    });
    socket.on('connect', () => {
      for (const part of parts) {
        socket.write(part);
      }
    });
  });
}

/**
 * Sends raw bytes and keeps the connection open, so the server goes on waiting for the rest of
 * the request.
 * @param {string} socketPath
 * @param {string | Buffer} bytes
 * @returns {Promise<{close: () => void}>}
 */
export function holdOpen(socketPath, bytes) {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath, () => {
      socket.write(bytes, () => resolve({ close: () => socket.destroy() }));
    });
    socket.on('error', reject);
  });
}

/**
 * Sends raw bytes and reads nothing until `resume`, like a client on a stalled link.
 * @param {string} socketPath
 * @param {string | Buffer} bytes
 * @returns {Promise<{resume: () => Promise<string>, close: () => void}>}
 */
export function openStalled(socketPath, bytes) {
  return new Promise((resolve, reject) => {
    let received = '';
    const socket = connect(socketPath, () => {
      socket.write(bytes, () => resolve({ resume, close: () => socket.destroy() }));
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      received += chunk;
    });
    socket.pause();
    const finished = new Promise((done, fail) => {
      socket.on('close', () => done(received));
      socket.on('error', fail);
    });
    finished.catch(reject);

    function resume() {
      socket.resume();
      return finished;
    }
  });
}
