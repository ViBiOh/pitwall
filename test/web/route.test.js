import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseRoute } from '../../src/web/js/lib/route.js';

const UUID = '3f2b8c1e-5d4a-4e7b-9c10-2a6f8d0b1e34';

describe('parseRoute', () => {
  const cases = new Map([
    ['the new session draft', ['#/new', { view: 'draft' }]],
    ['a session', [`#/s/${UUID}`, { view: 'session', id: UUID }]],
    [
      'an upper case session id',
      [`#/s/${UUID.toUpperCase()}`, { view: 'session', id: UUID.toUpperCase() }],
    ],
    ['an empty hash', ['', { view: 'home' }]],
    ['a bare hash', ['#', { view: 'home' }]],
    ['a login fragment', ['#login=abc', { view: 'home' }]],
    ['an id that is not a uuid', ['#/s/not-a-uuid', { view: 'home' }]],
    ['a trailing path', [`#/s/${UUID}/x`, { view: 'home' }]],
    ['an encoded slash', [`#/s/${UUID}%2Fx`, { view: 'home' }]],
    ['the draft with a suffix', ['#/new/x', { view: 'home' }]],
  ]);
  for (const [name, [hash, want]] of cases) {
    it(name, () => assert.deepEqual(parseRoute(/** @type {string} */ (hash)), want));
  }
});
