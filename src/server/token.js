import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writePrivateFileAtomic } from './atomic-file.js';
import { GROUP_OTHER_ACCESS, PRIVATE_FILE_MODE, TOKEN_BYTES, TOKEN_RE } from './constants.js';

const TOKEN_FILE = 'token';
const BEARER_PREFIX = 'Bearer ';

/** @param {string} value */
const digest = (value) => createHash('sha256').update(value).digest();

/**
 * @param {string | undefined} header
 * @param {string} token
 */
export function isAuthorized(header, token) {
  if (header === undefined || !header.startsWith(BEARER_PREFIX)) {
    return false;
  }
  const given = header.slice(BEARER_PREFIX.length);
  return TOKEN_RE.test(given) && timingSafeEqual(digest(given), digest(token));
}

/**
 * @param {string} stateDir
 * @param {{warn: (message: string) => void}} [log]
 * @returns {Promise<string | null>}
 */
async function readToken(stateDir, log) {
  const file = join(stateDir, TOKEN_FILE);
  let stats;
  try {
    stats = await lstat(file);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
  if (!stats.isFile() || stats.uid !== process.getuid?.()) {
    throw new Error(`${file} must be a regular file owned by you`);
  }
  if ((stats.mode & GROUP_OTHER_ACCESS) !== 0) {
    await chmod(file, PRIVATE_FILE_MODE);
    log?.warn(`tightened permissions on ${file}`);
  }
  const token = (await readFile(file, 'utf8')).trim();
  if (!TOKEN_RE.test(token)) {
    throw new Error(`${file} does not hold a valid token; run with --rotate-token`);
  }
  return token;
}

/**
 * @param {string} stateDir
 * @returns {Promise<string>}
 */
export async function loadToken(stateDir) {
  const token = await readToken(stateDir);
  if (!token) {
    throw new Error('No access token yet; start pitwall once first');
  }
  return token;
}

/**
 * A new token is only written by `persist`, so a failed start never replaces the token of a
 * running instance.
 * @param {string} stateDir
 * @param {{rotate?: boolean, log?: {warn: (message: string) => void}}} [options]
 * @returns {Promise<{token: string, persist: () => Promise<void>}>}
 */
export async function resolveToken(stateDir, { rotate = false, log } = {}) {
  const existing = rotate ? null : await readToken(stateDir, log);
  if (existing) {
    return { token: existing, persist: async () => {} };
  }
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  return {
    token,
    persist: () => writePrivateFileAtomic(join(stateDir, TOKEN_FILE), `${token}\n`),
  };
}
