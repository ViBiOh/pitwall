import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { TOAST_MS, UNDO_MS } from '../../src/web/js/constants.js';
import { createToaster } from '../../src/web/js/lib/toaster.js';
import { createFakeTimers } from './helpers/fake-net.js';

describe('createToaster', () => {
  const cases = {
    'a plain message': { offer: undefined, millis: TOAST_MS, extra: {} },
    'an undo offer': { offer: { undoId: 's1' }, millis: UNDO_MS, extra: { undoId: 's1' } },
    'a force offer': { offer: { forceId: 's2' }, millis: UNDO_MS, extra: { forceId: 's2' } },
  };
  for (const [name, { offer, millis, extra }] of Object.entries(cases)) {
    it(`${name} is shown, then cleared`, { concurrency: true }, () => {
      const fake = createFakeTimers();
      /** @type {unknown[]} */
      const actions = [];
      const toast = createToaster({
        dispatch: (action) => actions.push(action),
        timers: fake.timers,
      });
      toast('hello', offer);
      assert.deepEqual(actions, [{ type: 'ui/toast', message: 'hello', ...extra }]);
      assert.equal(
        fake.fire(() => true),
        millis,
      );
      assert.deepEqual(actions.at(-1), { type: 'ui/toast', message: null });
    });
  }

  it('a new message restarts the clock of the one before', () => {
    const fake = createFakeTimers();
    const toast = createToaster({ dispatch: () => {}, timers: fake.timers });
    toast('one');
    toast('two');
    assert.equal(fake.pending().length, 1);
  });
});
