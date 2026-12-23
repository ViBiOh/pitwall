import { MAX_BODY_BYTES, ROUTE_TEXT_PARAM_MAX_CHARS, UUID_RE } from './constants.js';
import { methodNotAllowed, notFound } from './errors.js';

/**
 * @template Handler
 * @typedef {object} Route
 * @property {string} method
 * @property {string} path
 * @property {Handler} handler
 * @property {number} [bodyLimit] MAX_BODY_BYTES when absent
 */

const INDEX_RE = /^(?:0|[1-9][0-9]{0,2})$/;

/**
 * @param {string} segment
 * @returns {string | null}
 */
function decodeText(segment) {
  if (segment === '' || segment.length > ROUTE_TEXT_PARAM_MAX_CHARS) {
    return null;
  }
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

const PARAM_PARSERS = {
  text: decodeText,
  index: (/** @type {string} */ segment) => (INDEX_RE.test(segment) ? segment : null),
  uuid: (/** @type {string} */ segment) => (UUID_RE.test(segment) ? segment.toLowerCase() : null),
};

/** @type {Map<string, keyof typeof PARAM_PARSERS>} */
const PARAM_KINDS = new Map([
  [':name', 'text'],
  [':taskId', 'text'],
  [':index', 'index'],
]);

/**
 * Parameters are UUIDs, lowercased so that they match the ids the server keeps, except the
 * names listed in PARAM_KINDS: text is any percent encoded text, and an index is a small decimal
 * number without leading zeros.
 * @template Handler
 * @param {Route<Handler>[]} table
 */
export function createRouter(table) {
  const routes = table.map(({ method, path, handler, bodyLimit = MAX_BODY_BYTES }) => ({
    method,
    segments: path.split('/').slice(1),
    handler,
    bodyLimit,
  }));

  /**
   * @param {string[]} segments
   * @param {string[]} parts
   * @returns {Record<string, string> | null}
   */
  function matchPath(segments, parts) {
    if (segments.length !== parts.length) {
      return null;
    }
    /** @type {Record<string, string>} */
    const params = {};
    for (const [index, segment] of segments.entries()) {
      if (!segment.startsWith(':')) {
        if (segment !== parts[index]) {
          return null;
        }
        continue;
      }
      const value = PARAM_PARSERS[PARAM_KINDS.get(segment) ?? 'uuid'](parts[index]);
      if (value === null) {
        return null;
      }
      params[segment.slice(1)] = value;
    }
    return params;
  }

  return {
    /**
     * @param {string} method
     * @param {string} pathname
     * @returns {{handler: Handler, params: Record<string, string>, bodyLimit: number}}
     */
    resolve(method, pathname) {
      const parts = pathname.split('/').slice(1);
      const allowed = [];
      for (const route of routes) {
        const params = matchPath(route.segments, parts);
        if (!params) {
          continue;
        }
        if (route.method === method) {
          return { handler: route.handler, params, bodyLimit: route.bodyLimit };
        }
        allowed.push(route.method);
      }
      if (allowed.length > 0) {
        throw methodNotAllowed(allowed.join(', '));
      }
      throw notFound();
    },
  };
}
