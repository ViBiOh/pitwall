import { chmod, lstat, mkdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { GROUP_OTHER_ACCESS, PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './constants.js';

/** @typedef {import('node:fs').Stats} Stats */
/** @typedef {Pick<import('./log.js').Logger, 'warn'>} WarnLog */

const KINDS = {
  file: {
    label: 'a regular file',
    matches: (/** @type {Stats} */ stats) => stats.isFile(),
    mode: PRIVATE_FILE_MODE,
  },
  directory: {
    label: 'a directory',
    matches: (/** @type {Stats} */ stats) => stats.isDirectory(),
    mode: PRIVATE_DIR_MODE,
  },
};

/** @typedef {keyof typeof KINDS} Kind */

/**
 * @param {Stats} stats from lstat or fstat, so a symlink is never followed
 * @param {string} path
 * @param {Kind} kind
 */
export function assertOwned(stats, path, kind) {
  if (!KINDS[kind].matches(stats) || stats.uid !== process.getuid?.()) {
    throw new Error(`${path} must be ${KINDS[kind].label} owned by you`);
  }
}

/** @param {Stats} stats */
export const isExposed = (stats) => (stats.mode & GROUP_OTHER_ACCESS) !== 0;

/**
 * @param {string} path
 * @param {Stats} stats
 * @param {Kind} kind
 * @param {WarnLog} [log]
 */
export async function tightenPrivate(path, stats, kind, log) {
  assertOwned(stats, path, kind);
  if (isExposed(stats)) {
    await chmod(path, KINDS[kind].mode);
    log?.warn(`tightened permissions on ${path}`);
  }
}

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
 * @param {WarnLog} [log]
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
  await tightenPrivate(dir, await lstat(dir), 'directory', log);
}
