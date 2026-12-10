import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAllowedHost, isAllowedOrigin, SECURITY_HEADERS } from '../../src/server/security.js';

test('isAllowedHost', async (t) => {
  /** @type {Record<string, [string | undefined, boolean]>} */
  const cases = {
    localhost: ['localhost', true],
    'localhost with port': ['localhost:33044', true],
    'loopback v4': ['127.0.0.1:1', true],
    'loopback v6': ['[::1]:80', true],
    'upper case': ['LOCALHOST:8080', true],
    'foreign host': ['evil.com', false],
    'suffix trick': ['localhost.evil.com', false],
    'prefix trick': ['127.0.0.1.nip.io', false],
    empty: ['', false],
    missing: [undefined, false],
    'port zero': ['localhost:0', false],
    'port too large': ['localhost:65536', false],
    'port not numeric': ['localhost:abc', false],
    'userinfo trick': ['localhost@evil.com', false],
    'trailing dot': ['localhost.', false],
  };
  for (const [name, [host, expected]] of Object.entries(cases)) {
    await t.test(name, () => assert.equal(isAllowedHost(host), expected));
  }
});

test('isAllowedOrigin', async (t) => {
  /** @type {Record<string, [string | undefined, string | undefined, boolean]>} */
  const cases = {
    'same origin': ['http://localhost:33044', 'localhost:33044', true],
    'case insensitive': ['HTTP://LOCALHOST:33044', 'localhost:33044', true],
    'other port': ['http://localhost:9999', 'localhost:33044', false],
    https: ['https://localhost:33044', 'localhost:33044', false],
    null: ['null', 'localhost:33044', false],
    missing: [undefined, 'localhost:33044', false],
    'missing host': ['http://localhost:33044', undefined, false],
    foreign: ['http://evil.com', 'localhost:33044', false],
  };
  for (const [name, [origin, host, expected]] of Object.entries(cases)) {
    await t.test(name, () => assert.equal(isAllowedOrigin(origin, host), expected));
  }
});

test('security headers lock down scripts, framing and caching', () => {
  const csp = SECURITY_HEADERS['Content-Security-Policy'];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /img-src 'self' blob:;/);
  assert.match(csp, /manifest-src 'self';/);
  assert.doesNotMatch(csp, /data:/);
  assert.match(csp, /require-trusted-types-for 'script'; trusted-types 'none'/);
  assert.equal(SECURITY_HEADERS['Cache-Control'], 'no-store');
  assert.equal(SECURITY_HEADERS['X-Content-Type-Options'], 'nosniff');
  assert.equal(SECURITY_HEADERS['Referrer-Policy'], 'no-referrer');
});
