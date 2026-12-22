import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_BODY_BYTES, ROUTE_TEXT_PARAM_MAX_CHARS } from '../../src/server/constants.js';
import { HttpError } from '../../src/server/errors.js';
import { createRouter } from '../../src/server/router.js';

const UUID = '0b7e1c2a-4d5e-4f60-8a71-92b3c4d5e6f7';
const OTHER_UUID = '11111111-2222-4333-8444-555555555555';
const SMALL = 1_000;
const LARGE = 9_000;

const handlers = {
  list: () => 'list',
  create: () => 'create',
  read: () => 'read',
  remove: () => 'remove',
  reconnect: () => 'reconnect',
  decide: () => 'decide',
  info: () => 'info',
};

const router = createRouter(
  /** @type {import('../../src/server/router.js').Route<() => string>[]} */ ([
    { method: 'GET', path: '/api/info', handler: handlers.info, bodyLimit: SMALL },
    { method: 'GET', path: '/api/sessions', handler: handlers.list, bodyLimit: SMALL },
    { method: 'POST', path: '/api/sessions', handler: handlers.create, bodyLimit: LARGE },
    { method: 'GET', path: '/api/sessions/:id', handler: handlers.read, bodyLimit: SMALL },
    { method: 'DELETE', path: '/api/sessions/:id', handler: handlers.remove, bodyLimit: SMALL },
    {
      method: 'POST',
      path: '/api/sessions/:id/mcp/:name/reconnect',
      handler: handlers.reconnect,
      bodyLimit: SMALL,
    },
    {
      method: 'POST',
      path: '/api/sessions/:id/permissions/:requestId',
      handler: handlers.decide,
      bodyLimit: SMALL,
    },
  ]),
);

/**
 * @param {number} status
 * @param {string} code
 * @param {Record<string, string>} [headers]
 */
const httpError =
  (status, code, headers = {}) =>
  (/** @type {unknown} */ err) => {
    assert.ok(err instanceof HttpError);
    assert.equal(err.status, status);
    assert.equal(err.code, code);
    assert.deepEqual(err.headers, headers);
    return true;
  };

test('resolve returns the handler, the parameters and the body limit of the route', () => {
  const cases = {
    'a fixed path': {
      method: 'GET',
      path: '/api/info',
      handler: handlers.info,
      params: {},
      limit: SMALL,
    },
    'a collection with a large body': {
      method: 'POST',
      path: '/api/sessions',
      handler: handlers.create,
      params: {},
      limit: LARGE,
    },
    'the same path for another method': {
      method: 'GET',
      path: '/api/sessions',
      handler: handlers.list,
      params: {},
      limit: SMALL,
    },
    'an id': {
      method: 'DELETE',
      path: `/api/sessions/${UUID}`,
      handler: handlers.remove,
      params: { id: UUID },
      limit: SMALL,
    },
    'two ids': {
      method: 'POST',
      path: `/api/sessions/${UUID}/permissions/${OTHER_UUID}`,
      handler: handlers.decide,
      params: { id: UUID, requestId: OTHER_UUID },
      limit: SMALL,
    },
  };
  for (const [name, { method, path, handler, params, limit }] of Object.entries(cases)) {
    const resolved = router.resolve(method, path);
    assert.equal(resolved.handler, handler, name);
    assert.deepEqual(resolved.params, params, name);
    assert.equal(resolved.bodyLimit, limit, name);
  }
});

test('id parameters are UUIDs and are lowercased', () => {
  const upper = UUID.toUpperCase();
  const mixed = `${UUID.slice(0, 18)}${UUID.slice(18).toUpperCase()}`;
  const accepted = {
    lowercase: [UUID, UUID],
    uppercase: [upper, UUID],
    mixed: [mixed, UUID],
  };
  for (const [name, [given, expected]] of Object.entries(accepted)) {
    assert.deepEqual(
      router.resolve('GET', `/api/sessions/${given}`).params,
      { id: expected },
      name,
    );
  }
  assert.deepEqual(
    router.resolve('POST', `/api/sessions/${upper}/permissions/${OTHER_UUID.toUpperCase()}`).params,
    { id: UUID, requestId: OTHER_UUID },
  );

  const refused = {
    'not hex': 'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz',
    'a missing group': UUID.slice(9),
    'too short': UUID.slice(0, -1),
    'too long': `${UUID}0`,
    'without dashes': UUID.replaceAll('-', ''),
    'a word': 'latest',
    'a number': '42',
    'an escaped dash': UUID.replace('-', '%2D'),
    'surrounded by spaces': `%20${UUID}%20`,
    'a dot segment': '..',
  };
  for (const [name, segment] of Object.entries(refused)) {
    assert.throws(
      () => router.resolve('GET', `/api/sessions/${segment}`),
      httpError(404, 'not_found'),
      name,
    );
  }
});

test('a request id that is not a UUID is not found, even for the right method', () => {
  assert.throws(
    () => router.resolve('POST', `/api/sessions/${UUID}/permissions/request-1`),
    httpError(404, 'not_found'),
  );
});

test('the name parameter is percent decoded and keeps its case', () => {
  const cases = {
    plain: ['github', 'github'],
    'a mixed case name': ['GitHub-MCP', 'GitHub-MCP'],
    'an escaped space': ['my%20server', 'my server'],
    'a plus sign stays a plus': ['a+b', 'a+b'],
    'an escaped slash': ['with%2Fslash', 'with/slash'],
    'an escaped percent': ['100%25', '100%'],
    'an escaped question mark and hash': ['a%3Fb%23c', 'a?b#c'],
    unicode: ['%C3%BCn%C3%AF%E2%9C%93', 'ünï✓'],
    'a dot': ['..', '..'],
    'an escaped dot dot': ['%2E%2E', '..'],
    'an escaped control character': ['a%07b', 'a\u0007b'],
    'an escaped null': ['a%00b', 'a\u0000b'],
    'an encoded UUID shape is not special': [UUID.toUpperCase(), UUID.toUpperCase()],
  };
  for (const [label, [segment, decoded]] of Object.entries(cases)) {
    const { params } = router.resolve('POST', `/api/sessions/${UUID}/mcp/${segment}/reconnect`);
    assert.deepEqual(params, { id: UUID, name: decoded }, label);
  }
});

test('a name that is empty, malformed or too long is not found', () => {
  const cases = {
    empty: '',
    'a lone percent': '%',
    'a truncated escape': '%E0%A4%A',
    'a bad escape': '%zz',
    'an invalid UTF-8 sequence': '%C3%28',
    'a lone surrogate': '%ED%A0%80',
    'one character past the limit': 'n'.repeat(ROUTE_TEXT_PARAM_MAX_CHARS + 1),
    'escapes past the limit': '%41'.repeat(ROUTE_TEXT_PARAM_MAX_CHARS / 3 + 1),
  };
  for (const [name, segment] of Object.entries(cases)) {
    assert.throws(
      () => router.resolve('POST', `/api/sessions/${UUID}/mcp/${segment}/reconnect`),
      httpError(404, 'not_found'),
      name,
    );
  }
});

test('a name of exactly the limit is accepted, counted before decoding', () => {
  const atLimit = 'n'.repeat(ROUTE_TEXT_PARAM_MAX_CHARS);
  assert.equal(
    router.resolve('POST', `/api/sessions/${UUID}/mcp/${atLimit}/reconnect`).params.name,
    atLimit,
  );
  const escaped = '%41'.repeat(ROUTE_TEXT_PARAM_MAX_CHARS / 3);
  assert.equal(
    router.resolve('POST', `/api/sessions/${UUID}/mcp/${escaped}/reconnect`).params.name,
    'A'.repeat(ROUTE_TEXT_PARAM_MAX_CHARS / 3),
  );
});

test('a path that matches with another method is 405 with the methods in Allow', () => {
  const cases = {
    'a collection': {
      method: 'DELETE',
      path: '/api/sessions',
      allow: 'GET, POST',
    },
    'an id': { method: 'POST', path: `/api/sessions/${UUID}`, allow: 'GET, DELETE' },
    'a fixed path': { method: 'POST', path: '/api/info', allow: 'GET' },
    'a path with a name': {
      method: 'GET',
      path: `/api/sessions/${UUID}/mcp/alpha/reconnect`,
      allow: 'POST',
    },
    'a method in lower case': { method: 'get', path: '/api/info', allow: 'GET' },
    'an unusual method': { method: 'PROPFIND', path: '/api/sessions', allow: 'GET, POST' },
  };
  for (const [name, { method, path, allow }] of Object.entries(cases)) {
    assert.throws(
      () => router.resolve(method, path),
      httpError(405, 'method_not_allowed', { Allow: allow }),
      name,
    );
  }
});

test('anything that matches no route is 404, whatever the method', () => {
  const paths = {
    root: '/',
    empty: '',
    'an unknown prefix': '/other',
    'an unknown api path': '/api/nothing',
    'the api root': '/api',
    'the api root with a slash': '/api/',
    'a trailing slash': '/api/sessions/',
    'a trailing slash after an id': `/api/sessions/${UUID}/`,
    'a double slash': '//api/sessions',
    'a case that differs': '/API/sessions',
    'a longer path': `/api/sessions/${UUID}/mcp/alpha/reconnect/more`,
    'a shorter path': `/api/sessions/${UUID}/mcp`,
    'an unknown action': `/api/sessions/${UUID}/mcp/alpha/explode`,
    'a name without its id': '/api/sessions/mcp/alpha/reconnect',
  };
  for (const [name, path] of Object.entries(paths)) {
    for (const method of ['GET', 'POST', 'DELETE']) {
      assert.throws(
        () => router.resolve(method, path),
        httpError(404, 'not_found'),
        `${name} ${method}`,
      );
    }
  }
});

test('an id that fails validation is 404 even where another method would match the shape', () => {
  assert.throws(
    () => router.resolve('POST', '/api/sessions/not-a-uuid'),
    httpError(404, 'not_found'),
  );
});

test('the first route of a method wins when two routes share a path', () => {
  const first = () => 'first';
  const second = () => 'second';
  const twice = createRouter([
    { method: 'GET', path: '/api/x', handler: first, bodyLimit: SMALL },
    { method: 'GET', path: '/api/x', handler: second, bodyLimit: LARGE },
  ]);
  const resolved = twice.resolve('GET', '/api/x');
  assert.equal(resolved.handler, first);
  assert.equal(resolved.bodyLimit, SMALL);
});

test('a router without routes finds nothing', () => {
  assert.throws(() => createRouter([]).resolve('GET', '/api/info'), httpError(404, 'not_found'));
});

test('a route without a body limit takes MAX_BODY_BYTES', () => {
  const handler = () => 'x';
  const resolved = createRouter([{ method: 'GET', path: '/api/x', handler }]).resolve(
    'GET',
    '/api/x',
  );
  assert.equal(resolved.bodyLimit, MAX_BODY_BYTES);
});
