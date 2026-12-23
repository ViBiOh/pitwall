import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MCP_AUTH_URL_MAX_CHARS } from '../../src/server/constants.js';
import { parseWebUrl } from '../../src/server/web-url.js';

test('parseWebUrl accepts plain web addresses only', () => {
  const cases = {
    https: ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
    http: ['http://127.0.0.1:8080/cb', 'http://127.0.0.1:8080/cb'],
    'a user name': ['https://user@example.com/', null],
    'a password': ['https://user:secret@example.com/', null],
    'another scheme': ['file:///etc/passwd', null],
    'a script scheme': ['javascript:alert(1)', null],
    'not an address': ['nope', null],
    'too long': [`https://example.com/${'x'.repeat(MCP_AUTH_URL_MAX_CHARS)}`, null],
    'not text': [undefined, null],
  };
  for (const [name, [raw, expected]] of Object.entries(cases)) {
    assert.equal(parseWebUrl(raw)?.href ?? null, expected, name);
  }
});
