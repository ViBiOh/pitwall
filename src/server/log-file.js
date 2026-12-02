import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  openSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  GROUP_OTHER_ACCESS,
  LOG_FILE_KEEP,
  LOG_FILE_MAX_BYTES,
  LOG_FILE_NAME,
  LOG_FILE_RETRY_MAX_MS,
  LOG_FILE_RETRY_MS,
  PRIVATE_FILE_MODE,
} from './constants.js';

// O_NOFOLLOW: a planted symlink cannot redirect the log somewhere else
const OPEN_FLAGS =
  constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;

/** @param {string} stateDir */
export const logFilePath = (stateDir) => join(stateDir, LOG_FILE_NAME);

/**
 * @param {string} path
 * @returns {{descriptor: number, size: number}}
 */
function openPrivate(path) {
  const descriptor = openSync(path, OPEN_FLAGS, PRIVATE_FILE_MODE);
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile() || stats.uid !== process.getuid?.()) {
      throw new Error(`${path} must be a regular file owned by you`);
    }
    if ((stats.mode & GROUP_OTHER_ACCESS) !== 0) {
      fchmodSync(descriptor, PRIVATE_FILE_MODE);
    }
    return { descriptor, size: stats.size };
  } catch (err) {
    closeSync(descriptor);
    throw err;
  }
}

/**
 * @param {string} path
 * @param {number} keep
 */
function rotate(path, keep) {
  for (let index = keep; index >= 1; index -= 1) {
    try {
      renameSync(index === 1 ? path : `${path}.${index - 1}`, `${path}.${index}`);
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') {
        throw err;
      }
    }
  }
}

/**
 * Private, size rotated server log that `make logs` tails. A failure never reaches the caller:
 * the file is dropped, `onError` is told once per failure, and the next write after a growing
 * delay tries to open it again, so logging cannot take the server down and heals by itself.
 * @param {string} path
 * @param {object} options
 * @param {(err: unknown) => void} options.onError
 * @param {number} [options.maxBytes]
 * @param {number} [options.keep] rotated files to retain, at least 1
 * @param {() => number} [options.now]
 * @returns {{write: (line: string) => void, close: () => void}}
 */
export function openLogFile(
  path,
  { onError, maxBytes = LOG_FILE_MAX_BYTES, keep = LOG_FILE_KEEP, now = Date.now },
) {
  /** @type {{descriptor: number, size: number} | null} */
  let current = null;
  let retryAt = 0;
  let delay = LOG_FILE_RETRY_MS;
  let closed = false;

  function drop() {
    const open = current;
    current = null;
    try {
      if (open) {
        closeSync(open.descriptor);
      }
    } catch {
      // the sink is already unusable and there is nowhere left to report to
    }
  }

  /** @param {unknown} err */
  function fail(err) {
    drop();
    retryAt = now() + delay;
    delay = Math.min(delay * 2, LOG_FILE_RETRY_MAX_MS);
    onError(err);
  }

  function open() {
    try {
      current = openPrivate(path);
      delay = LOG_FILE_RETRY_MS;
    } catch (err) {
      fail(err);
    }
  }

  open();

  return {
    write(line) {
      if (closed) {
        return;
      }
      if (!current) {
        if (now() < retryAt) {
          return;
        }
        open();
      }
      if (!current) {
        return;
      }
      try {
        const bytes = Buffer.from(line);
        if (current.size > 0 && current.size + bytes.length > maxBytes) {
          drop();
          rotate(path, keep);
          current = openPrivate(path);
        }
        writeSync(current.descriptor, bytes);
        current.size += bytes.length;
      } catch (err) {
        fail(err);
      }
    },
    close() {
      closed = true;
      drop();
    },
  };
}
