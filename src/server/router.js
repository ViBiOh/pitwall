import { HTTP_STATUS, ROUTE_TEXT_PARAM_MAX_CHARS, UUID_RE } from './constants.js';
import { HttpError } from './http.js';

/**
 * @template Handler
 * @typedef {[method: string, pattern: string, handler: Handler, bodyLimit: number]} Route
 */

const TEXT_PARAMS = new Set([':name', ':taskId']);
const INDEX_PARAMS = new Set([':index']);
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

/**
 * Parameters are UUIDs, lowercased so that they match the ids the server keeps, except the
 * names listed in TEXT_PARAMS, which are any percent encoded text, and those in INDEX_PARAMS,
 * which are small decimal numbers without leading zeros.
 * @template Handler
 * @param {Route<Handler>[]} table
 */
export function createRouter(table) {
  const routes = table.map(([method, pattern, handler, bodyLimit]) => ({
    method,
    segments: pattern.split('/').slice(1),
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
      if (INDEX_PARAMS.has(segment)) {
        if (!INDEX_RE.test(parts[index])) {
          return null;
        }
        params[segment.slice(1)] = parts[index];
        continue;
      }
      const value = TEXT_PARAMS.has(segment) ? decodeText(parts[index]) : parts[index];
      if (value === null || (!TEXT_PARAMS.has(segment) && !UUID_RE.test(value))) {
        return null;
      }
      params[segment.slice(1)] = TEXT_PARAMS.has(segment) ? value : value.toLowerCase();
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
        throw new HttpError(
          HTTP_STATUS.METHOD_NOT_ALLOWED,
          'method_not_allowed',
          'Method not allowed',
          {
            Allow: allowed.join(', '),
          },
        );
      }
      throw new HttpError(HTTP_STATUS.NOT_FOUND, 'not_found', 'Not found');
    },
  };
}
