import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createModeActions } from '../../src/web/js/lib/mode-actions.js';

/**
 * @param {{reject?: boolean}} [options]
 */
function setup({ reject = false } = {}) {
  /** @type {string[]} */
  const calls = [];
  const actions = createModeActions({
    applyToSession: async (sessionId, mode) => {
      calls.push(`apply ${sessionId} ${mode}`);
      if (reject) {
        throw new Error('nope');
      }
      return { permissionMode: mode === 'bypassPermissions' ? 'default' : mode };
    },
    remember: (mode) => calls.push(`remember ${mode}`),
    fail: (err) => calls.push(`fail ${err instanceof Error ? err.message : ''}`),
  });
  return { actions, calls };
}

describe('createModeActions', () => {
  it('changes a live session without remembering the mode', async () => {
    const { actions, calls } = setup();
    await actions.setMode('s1', 'plan');
    assert.deepEqual(calls, ['apply s1 plan']);
  });

  it('answers with the mode the server put in effect', async () => {
    const { actions } = setup();
    assert.deepEqual(await actions.setMode('s1', 'plan'), { permissionMode: 'plan' });
    assert.deepEqual(await actions.setMode('s1', 'bypassPermissions'), {
      permissionMode: 'default',
    });
  });

  it('remembers a mode picked for the next session and does not touch a session', () => {
    const { actions, calls } = setup();
    actions.setDraftMode('plan');
    assert.deepEqual(calls, ['remember plan']);
  });

  it('reports a failed change and still remembers nothing', async () => {
    const { actions, calls } = setup({ reject: true });
    assert.equal(await actions.setMode('s1', 'plan'), null);
    assert.deepEqual(calls, ['apply s1 plan', 'fail nope']);
  });
});
