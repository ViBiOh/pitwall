import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { MAX_BODY_BYTES, MAX_CONCURRENT_LARGE_BODIES } from '../../src/server/constants.js';
import { SECURITY_HEADERS } from '../../src/server/security.js';
import { loadStatic } from '../../src/server/static.js';
import { errorCode, makeCompressibleWebRoot, startStaticTestApp } from '../helpers/app.js';
import { holdOpen, LOCAL_HOST, openSse, rawExchange, request } from '../helpers/http.js';
import { settle, waitFor } from '../helpers/wait.js';

const UUID = '33333333-3333-4333-8333-333333333333';

/**
 * @param {string} token
 * @param {string} lengthHeader
 */
const oversizedHead = (token, lengthHeader) =>
  [
    `POST /api/sessions/${UUID}/interrupt HTTP/1.1`,
    `Host: ${LOCAL_HOST}`,
    `Origin: http://${LOCAL_HOST}`,
    `Authorization: Bearer ${token}`,
    'Content-Type: application/json',
    lengthHeader,
    '',
    '',
  ].join('\r\n');

test('auth: /api needs the exact bearer token', async (t) => {
  const { socketPath, token, call } = await startStaticTestApp(t);
  const cases = {
    missing: undefined,
    wrong: `Bearer ${'B'.repeat(43)}`,
    'lowercase scheme': `bearer ${token}`,
    'extra space': `Bearer  ${token}`,
    'token too long': `Bearer ${token}A`,
    basic: `Basic ${token}`,
  };
  for (const [name, authorization] of Object.entries(cases)) {
    const response = await request(socketPath, {
      path: '/api/info',
      headers: authorization ? { Authorization: authorization } : {},
    });
    assert.equal(response.status, 401, name);
    assert.equal(response.headers['www-authenticate'], 'Bearer', name);
    assert.equal(errorCode(response), 'unauthorized', name);
  }
  assert.equal((await call({ path: '/api/info' })).status, 200);
});

test('auth: static files need no token', async (t) => {
  const { socketPath } = await startStaticTestApp(t);
  assert.equal((await request(socketPath, { path: '/' })).status, 200);
});

test('host: allowed and rejected values apply to static and API requests', async (t) => {
  const { socketPath, call } = await startStaticTestApp(t);
  for (const host of ['localhost', 'localhost:33044', '127.0.0.1:1', '[::1]:80']) {
    const response = await call({ path: '/api/info', headers: { Host: host } });
    assert.equal(response.status, 200, host);
  }
  for (const host of ['evil.com', 'localhost.evil.com', '127.0.0.1.nip.io', '']) {
    for (const path of ['/', '/api/info']) {
      const response = await call({ path, headers: { Host: host } });
      assert.equal(response.status, 403, `${host} ${path}`);
      assert.equal(errorCode(response), 'forbidden_host');
    }
  }
  const missing = await request(socketPath, { path: '/', setHost: false });
  assert.equal(missing.status, 403);
});

test('origin: non-GET requests must come from the page itself', async (t) => {
  const { call } = await startStaticTestApp(t);
  /** @type {Record<string, [string | null | undefined, number]>} */
  const cases = {
    missing: [null, 403],
    null: ['null', 403],
    'other port': ['http://127.0.0.1:9999', 403],
    foreign: ['http://evil.com', 403],
    'same origin': [undefined, 202],
  };
  const { json: created } = await call({ method: 'POST', path: '/api/sessions', json: {} });
  const path = `/api/sessions/${created.session.id}/interrupt`;
  for (const [name, [origin, status]] of Object.entries(cases)) {
    const response = await call({ method: 'POST', path, origin, json: {} });
    assert.equal(response.status, status, name);
    if (status === 403) {
      assert.equal(errorCode(response), 'forbidden_origin', name);
    }
  }
  const mixedCase = await call({
    method: 'POST',
    path,
    headers: { Host: 'LocalHost:33044' },
    origin: 'HTTP://LOCALHOST:33044',
    json: {},
  });
  assert.equal(mixedCase.status, 202, 'other case');
  assert.equal((await call({ path: '/api/info', origin: null })).status, 200);
});

test('headers: every response carries the security headers', async (t) => {
  const { socketPath, token, call } = await startStaticTestApp(t);
  const responses = {
    200: await call({ path: '/api/info' }),
    static: await request(socketPath, { path: '/' }),
    401: await request(socketPath, { path: '/api/info' }),
    403: await call({ path: '/api/info', headers: { Host: 'evil.com' } }),
    404: await call({ path: '/api/nope' }),
    405: await call({ method: 'PUT', path: '/api/info' }),
    413: await rawExchange(socketPath, [oversizedHead(token, 'Content-Length: 2000000')]),
  };
  for (const [name, response] of Object.entries(responses)) {
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(response.headers[header.toLowerCase()], value, `${name} ${header}`);
    }
  }
});

test('static: a file is never kept by the browser, even with an If-None-Match', async (t) => {
  const { socketPath } = await startStaticTestApp(t);
  const served = await request(socketPath, {
    path: '/styles.css',
    headers: { 'If-None-Match': '*' },
  });
  assert.equal(served.status, 200);
  assert.equal(served.headers['cache-control'], 'no-store');
  assert.equal(served.headers.etag, undefined);
  assert.equal(served.text, 'body{}');
});

test('static compression: the best accepted encoding is served with Vary', async (t) => {
  const files = await loadStatic(await makeCompressibleWebRoot(t));
  const { socketPath } = await startStaticTestApp(t, { app: { files } });
  const identity = await request(socketPath, { path: '/index.html' });
  const decoders = { br: brotliDecompressSync, gzip: gunzipSync };
  /** @type {Record<string, {header: string | undefined, encoding: 'br' | 'gzip' | null}>} */
  const cases = {
    'br preferred over gzip': { header: 'gzip, br', encoding: 'br' },
    'gzip only': { header: 'gzip', encoding: 'gzip' },
    'br refused': { header: 'br;q=0, gzip', encoding: 'gzip' },
    wildcard: { header: '*', encoding: 'br' },
    'wildcard with br refused': { header: 'br;q=0, *', encoding: 'gzip' },
    'everything refused': { header: 'br;q=0, gzip;q=0', encoding: null },
    'identity only': { header: 'identity', encoding: null },
    'no header': { header: undefined, encoding: null },
  };
  assert.equal(identity.headers['content-encoding'], undefined);
  assert.equal(identity.headers.vary, 'Accept-Encoding');
  for (const [name, { header, encoding }] of Object.entries(cases)) {
    const headers = header === undefined ? {} : { 'Accept-Encoding': header };
    const served = await request(socketPath, { path: '/', headers });
    assert.equal(served.status, 200, name);
    assert.equal(served.headers['content-encoding'], encoding ?? undefined, name);
    assert.equal(served.headers.vary, 'Accept-Encoding', name);
    assert.equal(served.headers['content-length'], String(served.body.length), name);
    assert.deepEqual(encoding ? decoders[encoding](served.body) : served.body, identity.body, name);
  }
});

test('static compression: noise and tiny files stay identity for every Accept-Encoding', async (t) => {
  const files = await loadStatic(await makeCompressibleWebRoot(t));
  const { socketPath } = await startStaticTestApp(t, { app: { files } });
  for (const path of ['/noise.js', '/tiny.css']) {
    const expected = files.get(path);
    assert.ok(expected, path);
    const served = await request(socketPath, {
      path,
      headers: { 'Accept-Encoding': 'br, gzip, *' },
    });
    assert.equal(served.status, 200, path);
    assert.equal(served.headers['content-encoding'], undefined, path);
    assert.equal(served.headers.vary, 'Accept-Encoding', path);
    assert.deepEqual(served.body, expected.body, path);
  }
});

test('headers: the SSE response carries them too', async (t) => {
  const { socketPath, token } = await startStaticTestApp(t);
  const stream = await openSse(socketPath, { token });
  t.after(() => stream.close());
  assert.equal(stream.status, 200);
  assert.equal(stream.headers['content-type'], 'text/event-stream; charset=utf-8');
  assert.equal(stream.headers['x-accel-buffering'], 'no');
  for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(stream.headers[header.toLowerCase()], value, header);
  }
});

test('static: exact paths are served and everything else is 404', async (t) => {
  const { socketPath } = await startStaticTestApp(t);
  const served = {
    '/': 'text/html; charset=utf-8',
    '/index.html': 'text/html; charset=utf-8',
    '/styles.css': 'text/css; charset=utf-8',
    '/js/main.js': 'text/javascript; charset=utf-8',
    '/styles.css?v=2': 'text/css; charset=utf-8',
  };
  for (const [path, type] of Object.entries(served)) {
    const response = await request(socketPath, { path });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers['content-type'], type, path);
  }
  const missing = [
    '/../package.json',
    '/%2e%2e/package.json',
    '/js/../../bin/pitwall.js',
    '/js/main.js%00',
    '/JS/MAIN.JS',
    '//etc/passwd',
    '/files.json',
    '/js/',
    '/js/main.js/',
    '/api',
  ];
  for (const path of missing) {
    const response = await request(socketPath, { path });
    assert.equal(response.status, 404, path);
  }
});

test('static: other methods are 405', async (t) => {
  const { socketPath } = await startStaticTestApp(t);
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
    const response = await request(socketPath, { method, path: '/' });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.allow, 'GET', method);
  }
});

test('body: media type, size and syntax checks', async (t) => {
  const { call } = await startStaticTestApp(t);
  /** @param {Omit<NonNullable<Parameters<typeof request>[1]>, 'method' | 'path' | 'token'>} extra */
  const post = (extra) => call({ method: 'POST', path: '/api/sessions', ...extra });

  const wrongType = await post({ raw: '{}', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(wrongType.status, 415);
  assert.equal(errorCode(wrongType), 'unsupported_media_type');

  const charset = await post({
    raw: '{}',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
  assert.equal(charset.status, 201);

  const bad = await post({ raw: '{nope', headers: { 'Content-Type': 'application/json' } });
  assert.equal(bad.status, 400);
  assert.equal(errorCode(bad), 'invalid_json');

  const empty = await post({});
  assert.equal(empty.status, 201);
});

test('body: more than 1 MiB is 413 by content-length and when chunked', async (t) => {
  const { socketPath, token } = await startStaticTestApp(t);
  const declared = await rawExchange(socketPath, [
    oversizedHead(token, `Content-Length: ${MAX_BODY_BYTES + 1}`),
  ]);
  assert.equal(declared.status, 413);
  assert.equal(JSON.parse(declared.body).error.code, 'payload_too_large');

  const chunk = 'a'.repeat(400_000);
  const chunked = await rawExchange(socketPath, [
    oversizedHead(token, 'Transfer-Encoding: chunked'),
    ...Array.from({ length: 3 }, () => `${chunk.length.toString(16)}\r\n${chunk}\r\n`),
  ]);
  assert.equal(chunked.status, 413);
});

test('router: wrong methods are 405 with Allow, unknown paths are 404 JSON', async (t) => {
  const { call } = await startStaticTestApp(t);
  const put = await call({ method: 'PUT', path: '/api/sessions' });
  assert.equal(put.status, 405);
  assert.equal(put.headers.allow, 'GET, POST');
  assert.equal(errorCode(put), 'method_not_allowed');

  const options = await call({ method: 'OPTIONS', path: '/api/info' });
  assert.equal(options.status, 405);

  const unknown = await call({ path: '/api/unknown' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(errorCode(unknown), 'not_found');

  for (const path of [
    '/api/sessions/not-a-uuid/messages',
    `/api/sessions/${UUID}/nope`,
    '/api/sessions/',
  ]) {
    assert.equal((await call({ method: 'POST', path, json: { text: 'x' } })).status, 404, path);
  }
});

test('large uploads: the next one is a 429 with Retry-After while the budget is taken, and the budget comes back', async (t) => {
  const { call, socketPath, token } = await startStaticTestApp(t);
  const head = [
    'POST /api/sessions HTTP/1.1',
    `Host: ${LOCAL_HOST}`,
    `Origin: http://${LOCAL_HOST}`,
    `Authorization: Bearer ${token}`,
    'Content-Type: application/json',
    'Content-Length: 1000',
    '',
    '{',
  ].join('\r\n');
  const held = await Promise.all(
    Array.from({ length: MAX_CONCURRENT_LARGE_BODIES }, () => holdOpen(socketPath, head)),
  );
  t.after(() => held.forEach((upload) => upload.close()));
  const probe = () =>
    call({ method: 'POST', path: `/api/sessions/${UUID}/messages`, json: { text: 'hi' } });
  await waitFor(async () => (await probe()).status === 429, 'the upload budget to be taken');

  const refused = await probe();
  assert.equal(errorCode(refused), 'rate_limited');
  assert.equal(refused.headers['retry-after'], '1');
  const unaffected = {
    'a read': () => call({ path: '/api/info' }),
    'a small body': () => call({ method: 'POST', path: `/api/sessions/${UUID}/interrupt` }),
  };
  for (const [name, send] of Object.entries(unaffected)) {
    assert.notEqual((await send()).status, 429, name);
  }

  held.forEach((upload) => upload.close());
  await waitFor(async () => (await probe()).status !== 429, 'the upload budget to be released');
  assert.equal((await probe()).status, 404);
});

test('an unexpected handler failure is a generic 500 and is logged', async (t) => {
  const { call, agent, logLines } = await startStaticTestApp(t);
  agent.listSessions = async () => {
    throw new Error('secret detail');
  };
  const response = await call({ path: '/api/history' });
  assert.equal(response.status, 500);
  assert.deepEqual(response.json, {
    error: { code: 'internal', message: 'Internal server error' },
  });
  assert.equal(response.text.includes('secret detail'), false);
  assert.ok(logLines.some((line) => line.startsWith('error ') && line.includes('secret detail')));
});

test('a 500 is logged without the token or the values of secret variables', async (t) => {
  const password = 'pg-pass-4f9a1c7e';
  const { call, agent, logLines, token } = await startStaticTestApp(t, {
    app: { env: { DB_PASSWORD: password } },
  });
  agent.listSessions = async () => {
    throw new Error(`cannot reach db with ${password} and ${token}`);
  };
  assert.equal((await call({ path: '/api/history' })).status, 500);
  const logged = logLines.join('\n');
  assert.equal(logged.includes(password), false);
  assert.equal(logged.includes(token), false);
  assert.ok(
    logLines.some((line) => line.includes('cannot reach db with [redacted] and [redacted]')),
  );
});

test('a client that aborts mid-body is not logged as an error', async (t) => {
  const { socketPath, token, logLines } = await startStaticTestApp(t);
  const socket = connect(socketPath);
  await once(socket, 'connect');
  socket.write(`${oversizedHead(token, 'Content-Length: 100')}{"pro`);
  await settle();
  socket.destroy();
  await waitFor(() => logLines.some((line) => line.includes('aborted by the client')), 'the abort');
  assert.equal(
    logLines.some((line) => line.startsWith('error ')),
    false,
  );
  assert.equal((await request(socketPath, { path: '/' })).status, 200);
});

test('values of secret variables are redacted from stderr, failure reasons and the trace', async (t) => {
  const password = 'pg-pass-4f9a1c7e';
  const url = `postgres://app:${password}@db.internal/prod`;
  const { call, createSession, logLines, open, queries, token } = await startStaticTestApp(t, {
    app: { env: { DB_PASSWORD: password, PLAIN_SETTING: 'visible-value-1' } },
  });
  const created = await createSession();
  queries[0].options.stderr(`connecting to ${url}\n`);
  queries[0].fail(new Error(`cannot reach ${url} with ${token}`));
  await waitFor(() => logLines.some((line) => line.startsWith('warn session')), 'the failure log');

  const failed = logLines.find((line) => line.startsWith('warn session')) ?? '';
  assert.match(
    failed,
    /failed: cannot reach postgres:\/\/app:\[redacted\]@db\.internal\/prod with \[redacted\]$/,
  );
  const stderrLine = logLines.find((line) => line.includes('connecting to')) ?? '';
  assert.match(stderrLine, /connecting to postgres:\/\/app:\[redacted\]@db\.internal\/prod$/);

  const listed = await call({ path: '/api/sessions' });
  const summary = listed.json.sessions.find(
    (/** @type {{id: string}} */ item) => item.id === created.id,
  );
  assert.equal(
    summary.error,
    'cannot reach postgres://app:[redacted]@db.internal/prod with [redacted]',
  );

  const stream = await open({ path: `/api/stream?session=${created.id}&trace=1` });
  /** @type {any[]} */
  const frames = [];
  for (;;) {
    const frame = await stream.next();
    frames.push(frame);
    if (frame.event === 'trace' && frame.data.entry.kind === 'error') {
      break;
    }
  }
  const everything = JSON.stringify(frames);
  assert.equal(everything.includes(password), false);
  assert.equal(everything.includes(token), false);
  assert.match(
    everything,
    /cannot reach postgres:\/\/app:\[redacted\]@db\.internal\/prod with \[redacted\]/,
  );
  assert.equal(
    frames.some((frame) => frame.event === 'trace' && frame.data.entry.kind === 'stderr'),
    true,
  );
  for (const output of [JSON.stringify(logLines), JSON.stringify(summary)]) {
    assert.equal(output.includes(password), false);
    assert.equal(output.includes(token), false);
  }
});
