import { isAbsolute, relative, sep } from 'node:path';

/**
 * @param {string} dir
 * @param {string} path
 * @returns {boolean} whether the path is the directory or lies below it, by whole path segments
 */
export function isInside(dir, path) {
  const rel = relative(dir, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
