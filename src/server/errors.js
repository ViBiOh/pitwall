import { HTTP_STATUS } from './constants.js';

const STATUS_BY_CODE = new Map(
  /** @type {const} */ ([
    ['bad_request', HTTP_STATUS.BAD_REQUEST],
    ['bad_callback', HTTP_STATUS.BAD_REQUEST],
    ['state_mismatch', HTTP_STATUS.BAD_REQUEST],
    ['bypass_disabled', HTTP_STATUS.FORBIDDEN],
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

/** @typedef {typeof STATUS_BY_CODE extends Map<infer Code, number> ? Code : never} DomainErrorCode */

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

  get status() {
    return STATUS_BY_CODE.get(this.code) ?? HTTP_STATUS.INTERNAL;
  }
}
