import { chmod, lstat, mkdir, stat, unlink } from 'node:fs/promises';
import { connect } from 'node:net';
import { dirname, join, relative, sep } from 'node:path';
import {
  GROUP_OTHER_ACCESS,
  GROUP_OTHER_WRITE,
  LOOPBACK_HOST,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  SOCKET_UMASK,
  STICKY_BIT,
  SUN_PATH_BYTES_DARWIN,
  SUN_PATH_BYTES_OTHER,
} from './constants.js';

/** @param {string} platform */
const socketPathLimit = (platform) =>
  (platform === 'darwin' ? SUN_PATH_BYTES_DARWIN : SUN_PATH_BYTES_OTHER) - 1;

/**
 * @param {string} first the topmost directory that mkdir created
 * @param {string} dir the deepest one
 * @returns {string[]}
 */
function createdPaths(first, dir) {
  return relative(first, dir)
    .split(sep)
    .filter((part) => part !== '')
    .reduce((paths, part) => [...paths, join(paths.at(-1) ?? first, part)], [first]);
}

/**
 * @param {string} dir
 * @param {{warn: (message: string) => void}} [log]
 */
export async function ensurePrivateDir(dir, log) {
  const first = await mkdir(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  if (first !== undefined) {
    // The mode is cut by the umask and some file systems ignore it, so every directory that was
    // just created, the parents of an instance directory included, is set again
    for (const created of createdPaths(first, dir)) {
      await chmod(created, PRIVATE_DIR_MODE);
    }
  }
  const stats = await lstat(dir);
  if (!stats.isDirectory() || stats.uid !== process.getuid?.()) {
    throw new Error(`${dir} must be a directory owned by you`);
  }
  if ((stats.mode & GROUP_OTHER_ACCESS) !== 0) {
    await chmod(dir, PRIVATE_DIR_MODE);
    log?.warn(`tightened permissions on ${dir}`);
  }
}

/** @param {string} dir */
async function assertSafeSocketDir(dir) {
  const stats = await stat(dir);
  if (!stats.isDirectory()) {
    throw new Error(`${dir} is not a directory`);
  }
  const writableByOthers = (stats.mode & GROUP_OTHER_WRITE) !== 0;
  if (writableByOthers && (stats.mode & STICKY_BIT) === 0) {
    throw new Error(`${dir} is writable by other users; put the socket in a private directory`);
  }
}

/**
 * @param {string} path
 * @returns {Promise<boolean>} true when another process accepts connections
 */
function isServing(path) {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', (err) => {
      if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ECONNREFUSED') {
        resolve(false);
      } else {
        reject(err);
      }
    });
  });
}

/** @param {string} path */
async function clearStaleSocket(path) {
  let stats;
  try {
    stats = await lstat(path);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
      return;
    }
    throw err;
  }
  if (!stats.isSocket()) {
    throw new Error(`${path} exists and is not a socket`);
  }
  if (await isServing(path)) {
    throw new Error(`pitwall is already running on ${path}`);
  }
  await unlink(path);
}

/**
 * @param {import('node:http').Server} server
 * @param {string} path
 * @param {{platform?: string}} [options]
 * @returns {Promise<void>} the socket file goes away when the server closes
 */
export async function listenOnSocket(server, path, { platform = process.platform } = {}) {
  const limit = socketPathLimit(platform);
  if (Buffer.byteLength(path) > limit) {
    throw new Error(`Socket path is longer than ${limit} bytes: ${path}`);
  }
  await assertSafeSocketDir(dirname(path));
  await clearStaleSocket(path);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    // listen binds before it returns, so the umask only has to cover this call
    const previousUmask = process.umask(SOCKET_UMASK);
    try {
      server.listen(path, () => {
        server.off('error', reject);
        resolve(undefined);
      });
    } finally {
      process.umask(previousUmask);
    }
  });
  await chmod(path, PRIVATE_FILE_MODE);
}

/**
 * @param {import('node:http').Server} server
 * @param {number} port
 */
export function listenOnPort(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK_HOST, () => {
      server.off('error', reject);
      resolve(undefined);
    });
  });
}
