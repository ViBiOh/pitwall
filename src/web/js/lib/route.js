import { UUID_RE } from '../constants.js';

/** @typedef {import('./store.js').Route} Route */

/**
 * @param {string} hash
 * @returns {Route}
 */
export function parseRoute(hash) {
  if (hash === '#/new') {
    return { view: 'draft' };
  }
  const match = /^#\/s\/([^/]+)$/.exec(hash);
  return match && UUID_RE.test(match[1]) ? { view: 'session', id: match[1] } : { view: 'home' };
}
