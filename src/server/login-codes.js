import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  LOGIN_CODE_BYTES,
  LOGIN_CODE_TTL_MS,
  LOGIN_CODES_DIR_NAME,
  MAX_LOGIN_CODES,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  RANDOM_ID_BYTES,
} from './constants.js';

const USED_SUFFIX = '.used';

/** @param {string} stateDir */
const codesDir = (stateDir) => join(stateDir, LOGIN_CODES_DIR_NAME);

/** @param {string} code */
const fileOf = (code) => createHash('sha256').update(code).digest('hex');

/**
 * @param {unknown} err
 * @returns {boolean}
 */
const isMissing = (err) => /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT';

/**
 * @param {string} file
 * @returns {Promise<number | null>} the expiry of the code, null when the file is gone or unreadable
 */
async function readExpiry(file) {
  try {
    const expiresAt = Number((await readFile(file, 'utf8')).trim());
    return Number.isFinite(expiresAt) ? expiresAt : null;
  } catch {
    return null;
  }
}

/**
 * A login code is a file named after the hash of the code, so a process that only reads the
 * state directory cannot rebuild one, and `node bin/pitwall.js url` can mint codes while the server
 * runs. Every code is single use, and minting one never ends another. A code that is being
 * spent does not count toward the limit.
 * @param {string} stateDir
 * @param {{now?: () => number}} [options]
 * @returns {Promise<{code: string, expiresAt: number}>}
 */
export async function mintLoginCode(stateDir, { now = Date.now } = {}) {
  const dir = codesDir(stateDir);
  await mkdir(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  const live = [];
  for (const name of await readdir(dir)) {
    if (name.endsWith(USED_SUFFIX)) {
      continue;
    }
    const expiresAt = await readExpiry(join(dir, name));
    if (expiresAt === null || expiresAt <= now()) {
      await unlink(join(dir, name)).catch(() => {});
    } else {
      live.push({ name, expiresAt });
    }
  }
  live.sort((a, b) => a.expiresAt - b.expiresAt);
  for (const { name } of live.slice(0, Math.max(0, live.length - MAX_LOGIN_CODES + 1))) {
    await unlink(join(dir, name)).catch(() => {});
  }
  const code = randomBytes(LOGIN_CODE_BYTES).toString('base64url');
  const expiresAt = now() + LOGIN_CODE_TTL_MS;
  await writeFile(join(dir, fileOf(code)), `${expiresAt}\n`, {
    mode: PRIVATE_FILE_MODE,
    flag: 'wx',
  });
  return { code, expiresAt };
}

/**
 * The rename picks one winner when the same code arrives twice at once.
 * @param {string} stateDir
 * @param {string} code
 * @param {{now?: () => number}} [options]
 * @returns {Promise<boolean>} true when the code was valid and is now spent
 */
export async function consumeLoginCode(stateDir, code, { now = Date.now } = {}) {
  const file = join(codesDir(stateDir), fileOf(code));
  const claimed = `${file}.${randomBytes(RANDOM_ID_BYTES).toString('hex')}${USED_SUFFIX}`;
  try {
    await rename(file, claimed);
  } catch (err) {
    if (isMissing(err)) {
      return false;
    }
    throw err;
  }
  const expiresAt = await readExpiry(claimed);
  await unlink(claimed).catch(() => {});
  return expiresAt !== null && expiresAt > now();
}

/**
 * @param {string} stateDir
 * @param {(name: string) => boolean} selected
 */
async function removeLoginCodeFiles(stateDir, selected) {
  const dir = codesDir(stateDir);
  let names;
  try {
    names = await readdir(dir);
  } catch (err) {
    if (isMissing(err)) {
      return;
    }
    throw err;
  }
  for (const name of names.filter(selected)) {
    await unlink(join(dir, name)).catch(() => {});
  }
}

/** @param {string} stateDir */
export const revokeLoginCodes = (stateDir) => removeLoginCodeFiles(stateDir, () => true);

/**
 * A crash between the claim and the removal leaves a spent code behind. Only the server calls
 * this, before it listens, so no claim is in flight.
 * @param {string} stateDir
 */
export const pruneSpentLoginCodes = (stateDir) =>
  removeLoginCodeFiles(stateDir, (name) => name.endsWith(USED_SUFFIX));
