import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  LOGIN_CODE_RE,
  LOGIN_CODE_TTL_MS,
  LOGIN_CODES_DIR_NAME,
  LOGIN_FAILURE_WINDOW_MS,
  LOGIN_MAX_FAILURES,
  MAX_LOGIN_BODY_BYTES,
  MAX_LOGIN_CODES,
} from '../../src/server/constants.js';
import {
  consumeLoginCode,
  mintLoginCode,
  pruneSpentLoginCodes,
  revokeLoginCodes,
} from '../../src/server/login-codes.js';
import { createLoginThrottle } from '../../src/server/login-throttle.js';
import { SECURITY_HEADERS } from '../../src/server/security.js';
import { startTestApp } from '../helpers/app.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { LOCAL_HOST, rawExchange, request } from '../helpers/http.js';
import { makeTmpDir } from '../helpers/tmp.js';

const START = 1_000_000;

/** @param {string} dir */
const codesIn = (dir) => join(dir, LOGIN_CODES_DIR_NAME);

/** @param {string} code */
const hashOf = (code) => createHash('sha256').update(code).digest('hex');

/** @param {number} [now] */
function clockAt(now = START) {
  const clock = { now };
  return { clock, read: () => clock.now };
}

test('a minted code is 22 base64url characters held in a private file named by its hash', async (t) => {
  const dir = await makeTmpDir(t);
  const before = Date.now();
  const { code, expiresAt } = await mintLoginCode(dir);
  assert.match(code, LOGIN_CODE_RE);
  assert.ok(expiresAt >= before + LOGIN_CODE_TTL_MS);

  const file = join(codesIn(dir), hashOf(code));
  assert.deepEqual(await readdir(codesIn(dir)), [hashOf(code)]);
  assert.equal(await readFile(file, 'utf8'), `${expiresAt}\n`);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(codesIn(dir))).mode & 0o777, 0o700);
  assert.equal(
    (await readFile(file, 'utf8')).includes(code),
    false,
    'the file must not hold the code itself',
  );
  assert.equal(await consumeLoginCode(dir, code), true);
});

test('every minted code is different', async (t) => {
  const dir = await makeTmpDir(t);
  const codes = new Set();
  for (let i = 0; i < MAX_LOGIN_CODES; i += 1) {
    codes.add((await mintLoginCode(dir)).code);
  }
  assert.equal(codes.size, MAX_LOGIN_CODES);
});

test('a code lives until the end of its time to live and not a millisecond longer', async (t) => {
  const cases = {
    'at once': { advance: 0, valid: true },
    'one millisecond before the end': { advance: LOGIN_CODE_TTL_MS - 1, valid: true },
    'at the end': { advance: LOGIN_CODE_TTL_MS, valid: false },
    'after the end': { advance: LOGIN_CODE_TTL_MS + 1, valid: false },
  };
  for (const [name, { advance, valid }] of Object.entries(cases)) {
    const dir = await makeTmpDir(t);
    const { clock, read } = clockAt();
    const { code, expiresAt } = await mintLoginCode(dir, { now: read });
    assert.equal(expiresAt, START + LOGIN_CODE_TTL_MS, name);
    clock.now += advance;
    assert.equal(await consumeLoginCode(dir, code, { now: read }), valid, name);
    assert.deepEqual(await readdir(codesIn(dir)), [], `${name}: nothing is left behind`);
  }
});

test('a code can be used once', async (t) => {
  const dir = await makeTmpDir(t);
  const { code } = await mintLoginCode(dir);
  assert.equal(await consumeLoginCode(dir, code), true);
  assert.equal(await consumeLoginCode(dir, code), false);
  assert.deepEqual(await readdir(codesIn(dir)), []);
});

test('the same code arriving many times at once is accepted exactly once', async (t) => {
  const dir = await makeTmpDir(t);
  const { code } = await mintLoginCode(dir);
  const outcomes = await Promise.all(Array.from({ length: 25 }, () => consumeLoginCode(dir, code)));
  assert.equal(outcomes.filter(Boolean).length, 1);
  assert.deepEqual(await readdir(codesIn(dir)), []);
});

test('codes that are unknown, malformed or hostile are refused without touching anything else', async (t) => {
  const dir = await makeTmpDir(t);
  const { code } = await mintLoginCode(dir);
  const cases = {
    'a code that was never minted': 'A'.repeat(22),
    empty: '',
    'a prefix of the real code': code.slice(0, 21),
    'the real code with a suffix': `${code}x`,
    'a path that climbs out': '../../etc/passwd',
    'the name of the file of a real code': hashOf(code),
    'a code with a slash': 'a/b',
  };
  for (const [name, attempt] of Object.entries(cases)) {
    assert.equal(await consumeLoginCode(dir, attempt), false, name);
  }
  assert.deepEqual(await readdir(codesIn(dir)), [hashOf(code)]);
  assert.equal(await consumeLoginCode(dir, code), true);
});

test('minting a code keeps the others valid', async (t) => {
  const dir = await makeTmpDir(t);
  const first = await mintLoginCode(dir);
  const second = await mintLoginCode(dir);
  const third = await mintLoginCode(dir);
  for (const { code } of [third, first, second]) {
    assert.equal(await consumeLoginCode(dir, code), true);
  }
});

test('at most MAX_LOGIN_CODES codes wait, and minting one more ends the oldest', async (t) => {
  const dir = await makeTmpDir(t);
  const { clock, read } = clockAt();
  /** @type {string[]} */
  const codes = [];
  for (let i = 0; i <= MAX_LOGIN_CODES; i += 1) {
    codes.push((await mintLoginCode(dir, { now: read })).code);
    clock.now += 1;
  }
  assert.equal((await readdir(codesIn(dir))).length, MAX_LOGIN_CODES);
  assert.equal(await consumeLoginCode(dir, codes[0], { now: read }), false);
  for (const code of codes.slice(1)) {
    assert.equal(await consumeLoginCode(dir, code, { now: read }), true);
  }
});

test('codes that are being spent do not count toward MAX_LOGIN_CODES', async (t) => {
  const dir = await makeTmpDir(t);
  const { clock, read } = clockAt();
  /** @type {string[]} */
  const codes = [];
  for (let i = 0; i < MAX_LOGIN_CODES; i += 1) {
    codes.push((await mintLoginCode(dir, { now: read })).code);
    clock.now += 1;
  }
  const spent = ['0'.repeat(64), '1'.repeat(64)].map((hash) => `${hash}.0123456789abcdef.used`);
  for (const name of spent) {
    await writeFile(join(codesIn(dir), name), `${clock.now + LOGIN_CODE_TTL_MS}\n`);
  }
  const { code: newest } = await mintLoginCode(dir, { now: read });
  assert.equal(
    await consumeLoginCode(dir, codes[0], { now: read }),
    false,
    'the oldest is dropped',
  );
  for (const code of [...codes.slice(1), newest]) {
    assert.equal(await consumeLoginCode(dir, code, { now: read }), true);
  }
  assert.deepEqual((await readdir(codesIn(dir))).sort(), spent.sort(), 'claims are left alone');
});

test('pruning removes spent codes and keeps the live ones', async (t) => {
  const dir = await makeTmpDir(t);
  await pruneSpentLoginCodes(dir);
  const { code } = await mintLoginCode(dir);
  const spent = `${'a'.repeat(64)}.0123456789abcdef.used`;
  await writeFile(join(codesIn(dir), spent), `${Date.now() + LOGIN_CODE_TTL_MS}\n`);
  await pruneSpentLoginCodes(dir);
  assert.deepEqual(await readdir(codesIn(dir)), [hashOf(code)]);
  assert.equal(await consumeLoginCode(dir, code), true);
});

test('minting clears expired, unreadable and empty entries', async (t) => {
  const dir = await makeTmpDir(t);
  const { clock, read } = clockAt();
  const kept = await mintLoginCode(dir, { now: read });
  clock.now += 10;
  const expired = await mintLoginCode(dir, { now: () => START - LOGIN_CODE_TTL_MS - 5 });
  const folder = codesIn(dir);
  await writeFile(join(folder, 'junk'), 'not a number');
  await writeFile(join(folder, 'empty'), '');
  await writeFile(join(folder, 'infinite'), 'Infinity\n');
  const fresh = await mintLoginCode(dir, { now: read });
  assert.deepEqual((await readdir(folder)).sort(), [hashOf(kept.code), hashOf(fresh.code)].sort());
  assert.equal(await consumeLoginCode(dir, expired.code, { now: read }), false);
  assert.equal(await consumeLoginCode(dir, kept.code, { now: read }), true);
});

test('an entry that cannot be read as a file does not stop a mint or hide the codes', async (t) => {
  const dir = await makeTmpDir(t);
  const { code: earlier } = await mintLoginCode(dir);
  await mkdir(join(codesIn(dir), 'subfolder'));
  const { code } = await mintLoginCode(dir);
  assert.equal(await consumeLoginCode(dir, earlier), true);
  assert.equal(await consumeLoginCode(dir, code), true);
  assert.deepEqual(await readdir(codesIn(dir)), ['subfolder']);
});

test('a file that holds no expiry never makes a code valid', async (t) => {
  const dir = await makeTmpDir(t);
  const { code } = await mintLoginCode(dir);
  await writeFile(join(codesIn(dir), hashOf(code)), 'garbage');
  assert.equal(await consumeLoginCode(dir, code), false);
  assert.deepEqual(await readdir(codesIn(dir)), []);
});

test('revoking removes every code, and a missing directory is fine', async (t) => {
  const dir = await makeTmpDir(t);
  await revokeLoginCodes(dir);
  const codes = await Promise.all([mintLoginCode(dir), mintLoginCode(dir), mintLoginCode(dir)]);
  await revokeLoginCodes(dir);
  assert.deepEqual(await readdir(codesIn(dir)), []);
  for (const { code } of codes) {
    assert.equal(await consumeLoginCode(dir, code), false);
  }
  await revokeLoginCodes(dir);
});

test('a state directory that cannot be read is an error, not a refusal', async (t) => {
  const dir = await makeTmpDir(t);
  await writeFile(codesIn(dir), 'a file where the directory should be');
  await assert.rejects(consumeLoginCode(dir, 'A'.repeat(22)), { code: 'ENOTDIR' });
  await assert.rejects(revokeLoginCodes(dir), { code: 'ENOTDIR' });
  await assert.rejects(pruneSpentLoginCodes(dir), { code: 'ENOTDIR' });
});

test('the throttle lets LOGIN_MAX_FAILURES wrong codes through and then names the wait in seconds', () => {
  const { clock, read } = clockAt();
  const throttle = createLoginThrottle({ now: read });
  assert.equal(throttle.retryAfter(), 0);
  for (let i = 1; i < LOGIN_MAX_FAILURES; i += 1) {
    throttle.fail();
    assert.equal(throttle.retryAfter(), 0, `after ${i} failures`);
  }
  throttle.fail();

  const steps = [
    [0, 60],
    [1, 60],
    [999, 60],
    [1_000, 59],
    [1_001, 59],
    [58_999, 2],
    [59_000, 1],
    [59_999, 1],
    [LOGIN_FAILURE_WINDOW_MS, 0],
    [LOGIN_FAILURE_WINDOW_MS + 1, 0],
  ];
  for (const [elapsed, expected] of steps) {
    clock.now = START + elapsed;
    assert.equal(throttle.retryAfter(), expected, `+${elapsed}ms`);
  }
});

test('the window starts at the first failure and a new one starts after it ends', () => {
  const { clock, read } = clockAt();
  const throttle = createLoginThrottle({ now: read });
  for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i += 1) {
    throttle.fail();
  }
  clock.now = START + LOGIN_FAILURE_WINDOW_MS - 1;
  throttle.fail();
  assert.equal(throttle.retryAfter(), 1);

  clock.now = START + LOGIN_FAILURE_WINDOW_MS;
  assert.equal(throttle.retryAfter(), 0);
  throttle.fail();
  assert.equal(throttle.retryAfter(), 0, 'one failure of the new window is not a block');
  for (let i = 1; i < LOGIN_MAX_FAILURES; i += 1) {
    throttle.fail();
  }
  assert.equal(throttle.retryAfter(), 60);
});

test('failures that are spread over the window still add up, and old ones do not carry over', () => {
  const { clock, read } = clockAt();
  const throttle = createLoginThrottle({ now: read });
  for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
    clock.now = START + i * 5_000;
    throttle.fail();
  }
  assert.equal(throttle.retryAfter(), 15);

  clock.now = START + LOGIN_FAILURE_WINDOW_MS + 1;
  assert.equal(throttle.retryAfter(), 0);
  for (let i = 1; i < LOGIN_MAX_FAILURES; i += 1) {
    throttle.fail();
  }
  assert.equal(throttle.retryAfter(), 0);
});

/**
 * @param {import('node:test').TestContext} t
 * @param {{now?: () => number}} [options]
 */
async function startApp(t, { now } = {}) {
  const fake = createFakeAgent();
  const app = await startTestApp(t, { agent: fake.agent, now });
  /** @param {Parameters<typeof request>[1]} [options] */
  const anonymous = (options) => request(app.socketPath, options);
  /** @param {unknown} json */
  const login = (json) => anonymous({ method: 'POST', path: '/api/login', json });
  const mint = () => mintLoginCode(app.config.stateDir, { now });
  return { ...fake, ...app, anonymous, login, mint };
}

/** @param {{json: any}} response */
const errorCode = (response) => response.json.error.code;

test('a login code is exchanged once for the token, which then opens the API', async (t) => {
  const { anonymous, login, mint, token } = await startApp(t);
  assert.equal((await anonymous({ path: '/api/info' })).status, 401);
  const { code } = await mint();

  const accepted = await login({ code });
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.json, { token });
  assert.equal(accepted.headers['cache-control'], SECURITY_HEADERS['Cache-Control']);
  assert.match(String(accepted.headers['content-type']), /^application\/json/);
  assert.equal((await anonymous({ path: '/api/info', token: accepted.json.token })).status, 200);
  assert.equal((await anonymous({ path: '/api/info' })).status, 401);
});

test('a second use of a code, an unknown code and an expired code are all 401 invalid_code', async (t) => {
  const clock = { now: START };
  const { login, mint, token } = await startApp(t, { now: () => clock.now });
  const used = await mint();
  const expired = await mint();
  assert.equal((await login({ code: used.code })).status, 200);
  clock.now += LOGIN_CODE_TTL_MS;

  const fresh = await mint();
  const cases = {
    'a second use': used.code,
    'an unknown code': 'A'.repeat(22),
    'an expired code': expired.code,
  };
  for (const [name, code] of Object.entries(cases)) {
    const response = await login({ code });
    assert.equal(response.status, 401, name);
    assert.equal(errorCode(response), 'invalid_code', name);
    assert.equal(response.text.includes(token), false, name);
  }
  assert.equal((await login({ code: fresh.code })).status, 200);
});

test('a malformed login body is 400 bad_request and never reaches the codes', async (t) => {
  const clock = { now: START };
  const { anonymous, login, mint } = await startApp(t, { now: () => clock.now });
  const sample = (await mint()).code;
  const json = {
    'no code': {},
    'a number': { code: 5 },
    'a null': { code: null },
    'an empty code': { code: '' },
    'a short code': { code: sample.slice(1) },
    'a long code': { code: `${sample}A` },
    'a code with a bad character': { code: `${sample.slice(1)}!` },
    'an extra field': { code: sample, extra: true },
    'an array': [sample],
    'a string': sample,
  };
  for (const [name, body] of Object.entries(json)) {
    const response = await login(body);
    assert.equal(response.status, 400, name);
    assert.equal(errorCode(response), 'bad_request', name);
    clock.now += LOGIN_FAILURE_WINDOW_MS;
  }
  const raw = {
    'no body': undefined,
    'a body that is not JSON': '{"code":',
    'a body that is plain text': sample,
  };
  for (const [name, body] of Object.entries(raw)) {
    const response = await anonymous({
      method: 'POST',
      path: '/api/login',
      headers: { 'Content-Type': 'application/json' },
      raw: body,
    });
    assert.equal(response.status, 400, name);
    clock.now += LOGIN_FAILURE_WINDOW_MS;
  }
  const typed = await anonymous({
    method: 'POST',
    path: '/api/login',
    headers: { 'Content-Type': 'text/plain' },
    raw: JSON.stringify({ code: sample }),
  });
  assert.equal(typed.status, 415);
  clock.now += LOGIN_FAILURE_WINDOW_MS;
  const { code } = await mint();
  assert.equal((await login({ code })).status, 200);
});

test('only POST is allowed on the login route, with an Allow header', async (t) => {
  const { anonymous, mint, login } = await startApp(t);
  const { code } = await mint();
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const response = await anonymous({ method, path: '/api/login' });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.allow, 'POST', method);
    if (method !== 'HEAD') {
      assert.equal(errorCode(response), 'method_not_allowed', method);
    }
  }
  assert.equal((await login({ code })).status, 200);
});

test('the login route needs the page as the origin and a local host name', async (t) => {
  const { anonymous, mint, login, token } = await startApp(t);
  const { code } = await mint();
  const origins = {
    'another site': 'http://evil.example.com',
    'another port': 'http://localhost:9999',
    'https instead of http': `https://${LOCAL_HOST}`,
    'a null origin': 'null',
    'the page with a path': `http://${LOCAL_HOST}/`,
    'an empty origin': '',
    'no origin at all': null,
  };
  for (const [name, origin] of Object.entries(origins)) {
    const response = await anonymous({
      method: 'POST',
      path: '/api/login',
      json: { code },
      origin,
    });
    assert.equal(response.status, 403, name);
    assert.equal(errorCode(response), 'forbidden_origin', name);
    assert.equal(response.text.includes(token), false, name);
  }
  const hosts = {
    'another host': 'evil.example.com',
    'a host that only starts with localhost': 'localhost.evil.example.com',
    'a bad port': 'localhost:0',
    'no host': undefined,
  };
  for (const [name, host] of Object.entries(hosts)) {
    const response = await anonymous({
      method: 'POST',
      path: '/api/login',
      json: { code },
      setHost: false,
      headers: host === undefined ? {} : { Host: host },
      origin: host === undefined ? null : `http://${host}`,
    });
    assert.equal(response.status, 403, name);
    assert.equal(errorCode(response), 'forbidden_host', name);
  }
  const accepted = await login({ code });
  assert.equal(accepted.status, 200, 'refusals must not spend the code');
});

test('refusals of the origin or the method do not count as wrong codes', async (t) => {
  const { anonymous, mint, login } = await startApp(t);
  const { code } = await mint();
  for (let i = 0; i < LOGIN_MAX_FAILURES * 2; i += 1) {
    await anonymous({
      method: 'POST',
      path: '/api/login',
      json: { code },
      origin: 'http://evil.example.com',
    });
    await anonymous({ method: 'GET', path: '/api/login' });
  }
  assert.equal((await login({ code })).status, 200);
});

test('after LOGIN_MAX_FAILURES wrong attempts the route answers 429 with Retry-After until the window ends', async (t) => {
  const clock = { now: START };
  const { login, mint, logLines } = await startApp(t, { now: () => clock.now });
  const { code } = await mint();
  const wrong = [
    { code: 'A'.repeat(22) },
    { code: 'short' },
    {},
    { code: 'B'.repeat(22) },
    { code: 5 },
  ];
  for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
    const response = await login(wrong[i % wrong.length]);
    assert.ok([400, 401].includes(response.status), `attempt ${i + 1}`);
  }

  const steps = [
    { advance: 0, retryAfter: '60' },
    { advance: 30_000, retryAfter: '30' },
    { advance: 29_999, retryAfter: '1' },
  ];
  for (const { advance, retryAfter } of steps) {
    clock.now += advance;
    const blocked = await login({ code: 'C'.repeat(22) });
    assert.equal(blocked.status, 429, `+${advance}`);
    assert.equal(errorCode(blocked), 'rate_limited', `+${advance}`);
    assert.equal(blocked.headers['retry-after'], retryAfter, `+${advance}`);
  }

  const accepted = await login({ code });
  assert.equal(accepted.status, 200, 'a valid code gets in while wrong ones are blocked');
  assert.equal(logLines.join('\n').includes(code), false);

  clock.now += 1;
  assert.equal((await login({ code: 'C'.repeat(22) })).status, 401, 'the window is over');
});

test('a valid code is accepted at any point of a block, and the throttle goes on afterwards', async (t) => {
  const clock = { now: START };
  const { login, mint } = await startApp(t, { now: () => clock.now });
  for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
    await login({ code: 'A'.repeat(22) });
  }
  assert.equal((await login({ code: 'B'.repeat(22) })).status, 429);
  for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
    const { code } = await mint();
    assert.equal((await login({ code })).status, 200, `valid code ${i + 1}`);
  }
  const blocked = await login({ code: 'B'.repeat(22) });
  assert.equal(blocked.status, 429);
  assert.equal(errorCode(blocked), 'rate_limited');
  assert.equal(blocked.headers['retry-after'], '60');
});

test('a body that is too large, by length or by chunks, is 413 and counts as a failure', async (t) => {
  const { anonymous, login, mint, socketPath } = await startApp(t);
  const { code } = await mint();
  const padded = JSON.stringify({ code, pad: 'x'.repeat(MAX_LOGIN_BODY_BYTES) });
  const sized = await anonymous({
    method: 'POST',
    path: '/api/login',
    headers: { 'Content-Type': 'application/json' },
    raw: padded,
  });
  assert.equal(sized.status, 413);
  assert.equal(errorCode(sized), 'payload_too_large');

  const chunk = 'x'.repeat(MAX_LOGIN_BODY_BYTES + 1);
  const chunked = await rawExchange(socketPath, [
    [
      'POST /api/login HTTP/1.1',
      `Host: ${LOCAL_HOST}`,
      `Origin: http://${LOCAL_HOST}`,
      'Content-Type: application/json',
      'Transfer-Encoding: chunked',
      '',
      `${chunk.length.toString(16)}\r\n${chunk}\r\n0\r\n\r\n`,
    ].join('\r\n'),
  ]);
  assert.equal(chunked.status, 413);

  assert.equal((await login({ code })).status, 200);
});

test('wrong bodies of every kind add up to the same block', async (t) => {
  const { anonymous, login, mint } = await startApp(t);
  const { code } = await mint();
  const oversized = JSON.stringify({ code, pad: 'x'.repeat(MAX_LOGIN_BODY_BYTES) });
  const attempts = [
    () => login({ code: 'A'.repeat(22) }),
    () => login({}),
    () =>
      anonymous({
        method: 'POST',
        path: '/api/login',
        headers: { 'Content-Type': 'application/json' },
        raw: oversized,
      }),
    () =>
      anonymous({
        method: 'POST',
        path: '/api/login',
        headers: { 'Content-Type': 'text/plain' },
        raw: '{}',
      }),
  ];
  for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
    await attempts[i % attempts.length]();
  }
  for (const attempt of attempts) {
    const blocked = await attempt();
    assert.equal(blocked.status, 429);
    assert.equal(errorCode(blocked), 'rate_limited');
  }
});

test('right codes never add to the failures', async (t) => {
  const { login, mint } = await startApp(t);
  for (let i = 0; i < LOGIN_MAX_FAILURES + 5; i += 1) {
    const { code } = await mint();
    assert.equal((await login({ code })).status, 200, `login ${i + 1}`);
  }
});

test('a code that the server fails to spend is a 500 that never adds to the failures', async (t) => {
  const { login, mint, config } = await startApp(t);
  const dir = join(config.stateDir, LOGIN_CODES_DIR_NAME);
  const { code } = await mint();
  await chmod(dir, 0o500);
  try {
    for (let i = 0; i <= LOGIN_MAX_FAILURES; i += 1) {
      assert.equal((await login({ code })).status, 500, `login ${i + 1}`);
    }
  } finally {
    await chmod(dir, 0o700);
  }
  assert.equal((await login({ code })).status, 200);
});

test('the same code posted twice at once gives the token once', async (t) => {
  const { login, mint, token } = await startApp(t);
  const { code } = await mint();
  const responses = await Promise.all(Array.from({ length: 6 }, () => login({ code })));
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 401, 401, 401, 401, 401]);
  for (const response of responses) {
    assert.equal(response.text.includes(token), response.status === 200);
  }
});

test('the code and the token never reach the log', async (t) => {
  const { login, mint, logLines, token } = await startApp(t);
  const { code } = await mint();
  await login({ code: 'A'.repeat(22) });
  await login({ code });
  await login({ code });
  const logged = logLines.join('\n');
  assert.equal(logged.includes(code), false);
  assert.equal(logged.includes(token), false);
});

test('the other API routes keep needing the bearer token after a login', async (t) => {
  const { anonymous, login, mint } = await startApp(t);
  await login({ code: (await mint()).code });
  for (const path of ['/api/info', '/api/sessions', '/api/history', '/api/stream']) {
    const response = await anonymous({ path });
    assert.equal(response.status, 401, path);
    assert.equal(response.headers['www-authenticate'], 'Bearer', path);
  }
});
