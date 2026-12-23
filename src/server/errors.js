import { HTTP_STATUS } from './constants.js';

const DOMAIN_STATUS = new Map(
  /** @type {const} */ ([
    ['bad_request', HTTP_STATUS.BAD_REQUEST],
    ['bad_callback', HTTP_STATUS.BAD_REQUEST],
    ['state_mismatch', HTTP_STATUS.BAD_REQUEST],
    ['not_found', HTTP_STATUS.NOT_FOUND],
    ['not_live', HTTP_STATUS.CONFLICT],
    ['session_live', HTTP_STATUS.CONFLICT],
    ['session_busy', HTTP_STATUS.CONFLICT],
    ['recently_active', HTTP_STATUS.CONFLICT],
    ['already_live', HTTP_STATUS.CONFLICT],
    ['session_started', HTTP_STATUS.CONFLICT],
    ['mode_rejected', HTTP_STATUS.CONFLICT],
    ['model_rejected', HTTP_STATUS.CONFLICT],
    ['effort_rejected', HTTP_STATUS.CONFLICT],
    ['no_auth_flow', HTTP_STATUS.CONFLICT],
    ['auth_failed', HTTP_STATUS.CONFLICT],
    ['auth_unavailable', HTTP_STATUS.CONFLICT],
    ['too_many_sessions', HTTP_STATUS.TOO_MANY_REQUESTS],
    ['too_many_streams', HTTP_STATUS.TOO_MANY_REQUESTS],
    ['queue_full', HTTP_STATUS.TOO_MANY_REQUESTS],
    ['rate_limited', HTTP_STATUS.TOO_MANY_REQUESTS],
    ['shutting_down', HTTP_STATUS.SERVICE_UNAVAILABLE],
  ]),
);

const HTTP_LAYER_STATUS = new Map(
  /** @type {const} */ ([
    ['invalid_json', HTTP_STATUS.BAD_REQUEST],
    ['unauthorized', HTTP_STATUS.UNAUTHORIZED],
    ['invalid_code', HTTP_STATUS.UNAUTHORIZED],
    ['forbidden_host', HTTP_STATUS.FORBIDDEN],
    ['forbidden_origin', HTTP_STATUS.FORBIDDEN],
    ['bypass_disabled', HTTP_STATUS.FORBIDDEN],
    ['method_not_allowed', HTTP_STATUS.METHOD_NOT_ALLOWED],
    ['payload_too_large', HTTP_STATUS.PAYLOAD_TOO_LARGE],
    ['unsupported_media_type', HTTP_STATUS.UNSUPPORTED_MEDIA_TYPE],
    ['internal', HTTP_STATUS.INTERNAL],
  ]),
);

const STATUS = new Map([...DOMAIN_STATUS, ...HTTP_LAYER_STATUS]);

/** @typedef {typeof DOMAIN_STATUS extends Map<infer Code, number> ? Code : never} DomainErrorCode */
/** @typedef {typeof HTTP_LAYER_STATUS extends Map<infer Code, number> ? Code : never} HttpLayerCode */

export class DomainError extends Error {
  /**
   * @param {DomainErrorCode} code
   * @param {string} message
   * @param {{retryAfterSeconds?: number}} [options]
   */
  constructor(code, message, { retryAfterSeconds } = {}) {
    super(message);
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** What the HTTP layer and the validators refuse; routes.js turns every DomainError into one. */
export class HttpError extends Error {
  /**
   * @param {DomainErrorCode | HttpLayerCode} code
   * @param {string} message
   * @param {Record<string, string>} [headers]
   */
  constructor(code, message, headers = {}) {
    super(message);
    this.code = code;
    this.headers = headers;
  }

  get status() {
    return STATUS.get(this.code) ?? HTTP_STATUS.INTERNAL;
  }
}

/** @param {string} message */
export const badRequest = (message) => new HttpError('bad_request', message);

/** @param {string} allow */
export const methodNotAllowed = (allow) =>
  new HttpError('method_not_allowed', 'Method not allowed', { Allow: allow });

export const forbiddenOrigin = () => new HttpError('forbidden_origin', 'Origin not allowed');

export const forbiddenHost = () => new HttpError('forbidden_host', 'Host not allowed');

export const unauthorized = () =>
  new HttpError('unauthorized', 'Missing or invalid token', { 'WWW-Authenticate': 'Bearer' });

export const invalidCode = () =>
  new HttpError(
    'invalid_code',
    'This login link was already used or has expired; run `make url` for a new one',
  );

export const bypassDisabled = () =>
  new HttpError(
    'bypass_disabled',
    'bypassPermissions requires starting the server with --allow-bypass',
  );

export const unsupportedMediaType = () =>
  new HttpError('unsupported_media_type', 'Content-Type must be application/json');

export const invalidJson = () => new HttpError('invalid_json', 'Request body is not valid JSON');

export const notFound = () => new HttpError('not_found', 'Not found');

export const internalError = () => new HttpError('internal', 'Internal server error');

/** @param {string} [message] */
export const payloadTooLarge = (message = 'Request body is too large') =>
  new HttpError('payload_too_large', message);

/**
 * @param {number} seconds
 * @param {string} message
 */
export const rateLimited = (seconds, message) =>
  new HttpError('rate_limited', message, { 'Retry-After': String(seconds) });

/**
 * @param {unknown} err
 * @returns {string}
 */
export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * @param {unknown} err
 * @param {string} code a Node system error code such as ENOENT
 * @returns {boolean}
 */
export function isErrno(err, code) {
  return err instanceof Error && /** @type {NodeJS.ErrnoException} */ (err).code === code;
}

/**
 * @param {unknown} err
 * @returns {boolean} whether the file or directory does not exist
 */
export function isMissing(err) {
  return isErrno(err, 'ENOENT');
}
