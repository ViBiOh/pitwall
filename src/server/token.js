import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { writePrivateFileAtomic } from './atomic-file.js';
import { TOKEN_BYTES, TOKEN_RE } from './constants.js';
import { isMissing } from './errors.js';
import { tightenPrivate } from './private-fs.js';
import { statePaths } from './state-paths.js';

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
 * @param {Pick<import('./log.js').Logger, 'warn'>} [log]
 * @returns {Promise<string | null>}
 */
async function readToken(stateDir, log) {
  const file = statePaths(stateDir).token;
  let stats;
  try {
    stats = await lstat(file);
  } catch (err) {
    if (isMissing(err)) {
      return null;
    }
    throw err;
  }
  await tightenPrivate(file, stats, 'file', log);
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
 * @param {{rotate?: boolean, log?: Pick<import('./log.js').Logger, 'warn'>}} [options]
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
    persist: () => writePrivateFileAtomic(statePaths(stateDir).token, `${token}\n`),
  };
}
