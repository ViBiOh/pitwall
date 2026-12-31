import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createApiActions } from '../../src/web/js/lib/api-actions.js';
import { initialState } from '../../src/web/js/lib/state.js';
import { ApiError } from '../../src/web/js/net/api.js';

/** @typedef {import('../../src/web/js/lib/state.js').AppState} AppState */

/**
 * @param {Partial<AppState>} [overrides]
 * @param {Error|null} [failure] thrown by every call
 */
function setup(overrides = {}, failure = null) {
  /** @type {string[]} */
  const log = [];
  /** @type {unknown[]} */
  const failures = [];
  /** @type {unknown[]} */
  const dispatched = [];
  /** @param {string} name */
  const call =
    (name) =>
    async (/** @type {unknown[]} */ ...args) => {
      log.push([name, ...args].join(' '));
      if (failure) {
        throw failure;
      }
      return { sessionId: 'forked', skills: ['one'] };
    };
  const actions = createApiActions({
    api: /** @type {any} */ ({
      interrupt: call('interrupt'),
      sendNow: call('sendNow'),
      stopTask: call('stopTask'),
      setMode: call('setMode'),
      setModel: call('setModel'),
      setEffort: call('setEffort'),
      decide: call('decide'),
      send: call('send'),
      close: call('close'),
      fork: call('fork'),
      skills: call('skills'),
      image: call('image'),
    }),
    getState: () => ({ ...initialState, ...overrides }),
    dispatch: (action) => dispatched.push(action),
    navigate: (hash) => log.push(`navigate ${hash}`),
    resume: (sessionId) => {
      log.push(`resume ${sessionId}`);
    },
    rememberMode: (mode) => log.push(`remember ${mode}`),
    fail: (err) => failures.push(err),
  });
  return { actions, log, failures, dispatched };
}

const refused = new ApiError(500, 'internal', 'refused');
const unknown = new ApiError(404, 'not_found', 'unknown');
const onScreen = { route: /** @type {const} */ ({ view: 'session', id: 'a' }) };

describe('createApiActions', () => {
  describe('answers a fallback and reports a failure', () => {
    /** @type {Record<string, [(actions: ReturnType<typeof setup>['actions']) => Promise<unknown>, unknown]>} */
    const cases = {
      sendNow: [(actions) => actions.sendNow('a', 'm1'), false],
      stopTask: [(actions) => actions.stopTask('a', 't'), false],
      setMode: [(actions) => actions.setMode('a', 'plan'), null],
      setModel: [(actions) => actions.setModel('a', 'opus'), null],
      setEffort: [(actions) => actions.setEffort('a', 'high'), null],
      compact: [(actions) => actions.compact('a'), null],
      decide: [
        (actions) => actions.decide('a', 'r', /** @type {any} */ ({ behavior: 'deny' })),
        false,
      ],
    };
    for (const [name, [run, want]] of Object.entries(cases)) {
      it(name, async () => {
        const { actions, failures } = setup(onScreen, refused);
        assert.equal(await run(actions), want);
        assert.deepEqual(failures, [refused]);
      });
    }
  });

  it('compacts a session that is gone with a failure, never a resume', async () => {
    const { actions, log, failures } = setup({}, unknown);
    await actions.compact('gone');
    assert.deepEqual(log, ['send gone /compact ']);
    assert.deepEqual(failures, [unknown]);
  });

  it('answers that a message was asked to go now', async () => {
    const { actions, log } = setup(onScreen);
    assert.equal(await actions.sendNow('a', 'm1'), true);
    assert.deepEqual(log, ['sendNow a m1']);
  });

  it('interrupts the session on screen', async () => {
    const { actions, log } = setup(onScreen);
    await actions.interrupt();
    assert.deepEqual(log, ['interrupt a']);
  });

  it('interrupts nothing from the home view', async () => {
    const { actions, log } = setup();
    await actions.interrupt();
    assert.deepEqual(log, []);
  });

  it('reports a failed interrupt', async () => {
    const { actions, failures } = setup(onScreen, refused);
    await actions.interrupt();
    assert.deepEqual(failures, [refused]);
  });

  it('counts a request the server forgot as decided', async () => {
    const { actions, failures } = setup(onScreen, unknown);
    assert.equal(await actions.decide('a', 'r', /** @type {any} */ ({ behavior: 'deny' })), true);
    assert.deepEqual(failures, []);
  });

  describe('closeSession', () => {
    /** @type {Record<string, [Partial<AppState>, string[]]>} */
    const cases = {
      'goes home once the session on screen is closed': [onScreen, ['close a', 'navigate #/']],
      'stays on the screen of another session': [
        { route: { view: 'session', id: 'b' } },
        ['close a'],
      ],
    };
    for (const [name, [overrides, want]] of Object.entries(cases)) {
      it(name, async () => {
        const { actions, log } = setup(overrides);
        await actions.closeSession('a');
        assert.deepEqual(log, want);
      });
    }
  });

  it('changes a live session without remembering the mode', async () => {
    const { actions, log } = setup();
    await actions.setMode('a', 'plan');
    assert.deepEqual(log, ['setMode a plan']);
  });

  it('remembers a mode picked for the next session and touches no session', () => {
    const { actions, log } = setup();
    actions.setDraftMode('plan');
    assert.deepEqual(log, ['remember plan']);
  });

  it('resumes the session a fork made', async () => {
    const { actions, log } = setup();
    await actions.fork('a', 'message');
    assert.deepEqual(log, ['fork a message', 'resume forked']);
  });

  it('resumes nothing when the fork failed', async () => {
    const { actions, log, failures } = setup({}, refused);
    await actions.fork('a', 'message');
    assert.deepEqual(log, ['fork a message']);
    assert.deepEqual(failures, [refused]);
  });

  it('answers the message of a failed skills load instead of reporting it', async () => {
    const { actions, failures, dispatched } = setup({}, refused);
    assert.deepEqual(await actions.loadSkills('a'), { ok: false, message: 'refused' });
    assert.deepEqual([failures, dispatched], [[], []]);
  });

  it('stores the skills it loaded', async () => {
    const { actions, dispatched } = setup();
    assert.deepEqual(await actions.loadSkills('a'), { ok: true, value: ['one'] });
    assert.deepEqual(dispatched, [{ type: 'skills/loaded', sessionId: 'a', skills: ['one'] }]);
  });

  /** @type {Record<string, [Error, string]>} */
  const imageFailures = {
    'an image gone from the transcript': [unknown, 'This image is no longer in the transcript.'],
    'any other failure': [refused, 'refused'],
  };
  for (const [name, [error, want]] of Object.entries(imageFailures)) {
    it(`answers the message of ${name}`, async () => {
      const { actions } = setup({}, error);
      assert.deepEqual(await actions.loadImage('a', 'u', 0), { ok: false, message: want });
    });
  }
});
