import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * @param {string} name
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<string | null>} the first executable of that name in a PATH directory
 */
export async function findExecutable(name, env) {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    // A relative entry would depend on the directory the server was started in
    if (!isAbsolute(dir)) {
      continue;
    }
    const candidate = join(dir, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this directory
    }
  }
  return null;
}
