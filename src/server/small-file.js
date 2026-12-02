import { readFile, stat } from 'node:fs/promises';
import { SMALL_FILE_MAX_BYTES } from './constants.js';

/**
 * Reads a user owned config file that may be missing or hostile: only a regular file of bounded
 * size is read, so a symlink to a device or a huge file cannot stall or exhaust the server.
 * @param {string} path
 * @param {{warn: (message: string) => void}} log
 * @returns {Promise<string | null>} null when the file is missing or unusable
 */
export async function readSmallFile(path, log) {
  try {
    const stats = await stat(path);
    if (!stats.isFile() || stats.size > SMALL_FILE_MAX_BYTES) {
      log.warn(`ignoring ${path}: not a regular file of at most ${SMALL_FILE_MAX_BYTES} bytes`);
      return null;
    }
    return await readFile(path, 'utf8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') {
      log.warn(`ignoring ${path}: ${err instanceof Error ? err.message : err}`);
    }
    return null;
  }
}
