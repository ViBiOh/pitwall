import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * @param {string} path
 * @returns {boolean} whether the path is a file the server may run, a directory being no program
 */
export function isExecutableFile(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * @param {string} name
 * @param {Record<string, string | undefined>} env
 * @returns {string | null} the first executable of that name in a PATH directory
 */
export function findExecutable(name, env) {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    // A relative entry would depend on the directory the server was started in
    if (!isAbsolute(dir)) {
      continue;
    }
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}
