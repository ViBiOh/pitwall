import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bypassDisabled,
  forbiddenHost,
  forbiddenOrigin,
  HttpError,
  internalError,
  invalidCode,
  invalidJson,
  isMissing,
  methodNotAllowed,
  notFound,
  payloadTooLarge,
  rateLimited,
  unauthorized,
  unsupportedMediaType,
} from '../../src/server/errors.js';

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
    invalidCode: [
      invalidCode(),
      [
        401,
        'invalid_code',
        'This login link was already used or has expired; run `make url` for a new one',
        {},
      ],
    ],
    bypassDisabled: [
      bypassDisabled(),
      [
        403,
        'bypass_disabled',
        'bypassPermissions requires starting the server with --allow-bypass',
        {},
      ],
    ],
    unsupportedMediaType: [
      unsupportedMediaType(),
      [415, 'unsupported_media_type', 'Content-Type must be application/json', {}],
    ],
    invalidJson: [invalidJson(), [400, 'invalid_json', 'Request body is not valid JSON', {}]],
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

test('isMissing is true only for an ENOENT error', () => {
  const cases = {
    missing: [Object.assign(new Error('gone'), { code: 'ENOENT' }), true],
    'another errno': [Object.assign(new Error('denied'), { code: 'EACCES' }), false],
    'not an error': [{ code: 'ENOENT' }, false],
  };
  for (const [name, [err, expected]] of Object.entries(cases)) {
    assert.equal(isMissing(err), expected, name);
  }
});
