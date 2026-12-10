import { MAX_PORT, PORT_RE } from './constants.js';

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), usb=(), payment=()',
  'Cache-Control': 'no-store',
});

const HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?$/i;

/** @param {string | undefined} host */
export function isAllowedHost(host) {
  const match = HOST_RE.exec(host ?? '');
  if (!match) {
    return false;
  }
  const port = match[1];
  return (
    port === undefined || (PORT_RE.test(port) && Number(port) >= 1 && Number(port) <= MAX_PORT)
  );
}

/**
 * @param {string | undefined} origin
 * @param {string | undefined} host
 */
export function isAllowedOrigin(origin, host) {
  if (typeof origin !== 'string' || typeof host !== 'string') {
    return false;
  }
  return origin.toLowerCase() === `http://${host.toLowerCase()}`;
}
