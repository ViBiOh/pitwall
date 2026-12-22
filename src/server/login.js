import { HTTP_STATUS, MAX_LOGIN_BODY_BYTES } from './constants.js';
import { forbiddenOrigin, HttpError, methodNotAllowed, rateLimited } from './errors.js';
import { readJsonBody, sendJson } from './http.js';
import { consumeLoginCode } from './login-codes.js';
import { createLoginThrottle } from './login-throttle.js';
import { isAllowedOrigin } from './security.js';
import { parseLogin } from './validate.js';

/**
 * @param {object} deps
 * @param {string} deps.stateDir
 * @param {string} deps.token handed to the browser that presents a valid code
 * @param {() => number} deps.now
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, host: string) => Promise<void>}
 */
export function createLogin({ stateDir, token, now }) {
  const throttle = createLoginThrottle({ now });

  return async (req, res, host) => {
    if (req.method !== 'POST') {
      throw methodNotAllowed('POST');
    }
    if (!isAllowedOrigin(req.headers.origin, host)) {
      throw forbiddenOrigin();
    }
    // Codes cannot be guessed, so the throttle only slows what fails: a valid code is always taken
    const wait = throttle.retryAfter();
    try {
      const { code } = parseLogin(await readJsonBody(req, { limit: MAX_LOGIN_BODY_BYTES }));
      if (!(await consumeLoginCode(stateDir, code, { now }))) {
        throw new HttpError(
          'invalid_code',
          'This login link was already used or has expired; run `make url` for a new one',
        );
      }
    } catch (err) {
      // Every refused body feeds the throttle, but a fault of the server says nothing about a guess
      if (!(err instanceof HttpError) || err.status >= HTTP_STATUS.INTERNAL) {
        throw err;
      }
      if (wait > 0) {
        throw rateLimited(wait, 'Too many wrong login codes; wait a little');
      }
      throttle.fail();
      throw err;
    }
    sendJson(res, HTTP_STATUS.OK, { token });
  };
}
