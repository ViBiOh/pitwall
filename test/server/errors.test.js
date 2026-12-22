import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DomainError,
  forbiddenHost,
  forbiddenOrigin,
  HttpError,
  internalError,
  methodNotAllowed,
  notFound,
  payloadTooLarge,
  rateLimited,
  unauthorized,
} from '../../src/server/errors.js';

test('a DomainError takes its status from its code', () => {
  const cases = {
    bad_request: 400,
    not_found: 404,
    session_busy: 409,
    rate_limited: 429,
    shutting_down: 503,
  };
  for (const [code, status] of Object.entries(cases)) {
    const err = new DomainError(/** @type {any} */ (code), 'message');
    assert.equal(err.status, status, code);
  }
});

test('an HttpError takes its status from the domain and the HTTP layer codes alike', () => {
  const cases = {
    bad_request: 400,
    invalid_json: 400,
    unauthorized: 401,
    invalid_code: 401,
    forbidden_host: 403,
    forbidden_origin: 403,
    bypass_disabled: 403,
    not_found: 404,
    method_not_allowed: 405,
    payload_too_large: 413,
    unsupported_media_type: 415,
    rate_limited: 429,
    internal: 500,
  };
  for (const [code, status] of Object.entries(cases)) {
    assert.equal(new HttpError(/** @type {any} */ (code), 'message').status, status, code);
  }
});

test('the factories carry the wire status, code, message and headers', () => {
  const cases = {
    methodNotAllowed: [
      methodNotAllowed('GET, POST'),
      [405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET, POST' }],
    ],
    forbiddenOrigin: [forbiddenOrigin(), [403, 'forbidden_origin', 'Origin not allowed', {}]],
    forbiddenHost: [forbiddenHost(), [403, 'forbidden_host', 'Host not allowed', {}]],
    unauthorized: [
      unauthorized(),
      [401, 'unauthorized', 'Missing or invalid token', { 'WWW-Authenticate': 'Bearer' }],
    ],
    notFound: [notFound(), [404, 'not_found', 'Not found', {}]],
    internalError: [internalError(), [500, 'internal', 'Internal server error', {}]],
    payloadTooLarge: [
      payloadTooLarge(),
      [413, 'payload_too_large', 'Request body is too large', {}],
    ],
    'payloadTooLarge with a message': [
      payloadTooLarge('Image 1 is too big'),
      [413, 'payload_too_large', 'Image 1 is too big', {}],
    ],
    rateLimited: [
      rateLimited(7, 'Slow down'),
      [429, 'rate_limited', 'Slow down', { 'Retry-After': '7' }],
    ],
  };
  for (const [name, [err, expected]] of Object.entries(cases)) {
    const error = /** @type {HttpError} */ (err);
    assert.deepEqual([error.status, error.code, error.message, error.headers], expected, name);
  }
});
