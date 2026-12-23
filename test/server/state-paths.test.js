import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statePaths } from '../../src/server/state-paths.js';

test('every state file has its fixed name inside the state dir', () => {
  assert.deepEqual(statePaths('/state'), {
    token: '/state/token',
    log: '/state/pitwall.log',
    pid: '/state/pitwall.pid',
    loginCodes: '/state/logins',
    liveList: '/state/live-sessions.json',
    piArchived: '/state/pi-archived.json',
    socket: '/state/tunnel.sock',
  });
});
