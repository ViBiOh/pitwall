import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as server from '../../src/server/constants.js';
import * as web from '../../src/web/js/constants.js';

test('the constants that the browser cannot import from the server are equal', () => {
  assert.equal(web.PROTOCOL_VERSION, server.PROTOCOL_VERSION);
  assert.equal(web.UUID_RE.source, server.UUID_RE.source);
  assert.equal(web.UUID_RE.flags, server.UUID_RE.flags);
});
