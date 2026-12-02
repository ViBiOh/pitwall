import { basename, isAbsolute, join, resolve } from 'node:path';
import { APP_DIR_NAME, MAX_FAVORITES } from './constants.js';
import { homeDir } from './home.js';
import { readSmallFile } from './small-file.js';

/** @typedef {import('../protocol.js').ServerInfo['favorites'][number]} Favorite */

/**
 * @param {string} path
 * @param {string} home
 */
const expandHome = (path, home) =>
  path === '~' || path.startsWith('~/') ? join(home, path.slice(1)) : path;

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function resolveConfigDir(env) {
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && isAbsolute(xdg) ? xdg : join(homeDir(env), '.config');
  return join(base, APP_DIR_NAME);
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
const favoritesFile = (env) => join(resolveConfigDir(env), 'projects');

/**
 * @param {string} text
 * @param {string} home
 * @returns {string[]}
 */
function parseFile(text, home) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => expandHome(line, home));
}

/**
 * Curated directories, --project flags first and then the projects file. An entry that is not an
 * existing directory inside the root is skipped with a warning, so a stale file never blocks the
 * server.
 * @param {object} options
 * @param {string[]} options.flags
 * @param {Record<string, string | undefined>} options.env
 * @param {{resolve: (path: string) => Promise<string | null>, path: string}} options.root
 * @param {{warn: (message: string) => void}} options.log
 * @returns {Promise<Favorite[]>}
 */
export async function loadFavorites({ flags, env, root, log }) {
  const home = homeDir(env);
  const file = favoritesFile(env);
  const text = await readSmallFile(file, log);
  const candidates = [
    ...flags.map((flag) => resolve(expandHome(flag, home))),
    ...(text === null ? [] : parseFile(text, home)),
  ];
  /** @type {Map<string, Favorite>} */
  const found = new Map();
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) {
      log.warn(`skipping favorite ${candidate}: not an absolute path`);
      continue;
    }
    const real = await root.resolve(candidate);
    if (real === null) {
      log.warn(`skipping favorite ${candidate}: not a directory inside ${root.path}`);
    } else if (found.size >= MAX_FAVORITES && !found.has(real)) {
      log.warn(`skipping favorite ${candidate}: at most ${MAX_FAVORITES} favorites`);
    } else if (!found.has(real)) {
      found.set(real, { label: basename(real) || real, path: real });
    }
  }
  return [...found.values()];
}
