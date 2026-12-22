import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createMcpActions } from '../../src/web/js/lib/mcp-actions.js';
import { ApiError } from '../../src/web/js/net/api.js';

describe('createMcpActions', () => {
  const servers = [{ name: 'files', status: 'connected' }];

  /** @param {Error|null} failure */
  function setup(failure) {
    /** @type {unknown[]} */
    const dispatched = [];
    const answer = async () => {
      if (failure) {
        throw failure;
      }
      return { servers };
    };
    const actions = createMcpActions({
      api: /** @type {any} */ ({
        reconnectMcp: answer,
        setMcpEnabled: answer,
        startMcpAuth: answer,
        completeMcpAuth: answer,
        signOutMcp: answer,
      }),
      dispatch: (action) => dispatched.push(action),
    });
    return { actions, dispatched };
  }

  it('applies the refreshed server list of a call', async () => {
    const { actions, dispatched } = setup(null);
    const outcome = await actions.reconnectMcp('s1', 'files');
    assert.deepEqual(outcome, { ok: true, result: { servers } });
    assert.deepEqual(dispatched, [{ type: 'mcp/loaded', sessionId: 's1', servers }]);
  });

  /** @type {Record<string, [Error, {code: string, message: string}]>} */
  const failures = {
    'an answer of the server': [
      new ApiError(409, 'no_auth_flow', 'No sign in is waiting'),
      { code: 'no_auth_flow', message: 'No sign in is waiting' },
    ],
    'a failure of the page': [
      new TypeError('boom'),
      { code: 'unknown', message: 'Something went wrong' },
    ],
  };
  for (const [name, [error, want]] of Object.entries(failures)) {
    it(`answers the code and message of ${name}`, async () => {
      const { actions, dispatched } = setup(error);
      const outcome = await actions.finishMcpAuth('s1', 'files', 'http://127.0.0.1/cb');
      assert.deepEqual(outcome, { ok: false, ...want });
      assert.deepEqual(dispatched, []);
    });
  }
});
