import { MCP_AUTH_URL_MAX_CHARS } from './constants.js';

/**
 * @param {unknown} raw
 * @returns {URL | null} a plain web address without credentials, or null
 */
export function parseWebUrl(raw) {
  if (typeof raw !== 'string' || raw.length > MCP_AUTH_URL_MAX_CHARS) {
    return null;
  }
  try {
    const url = new URL(raw);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    return web && url.username === '' && url.password === '' ? url : null;
  } catch {
    return null;
  }
}
