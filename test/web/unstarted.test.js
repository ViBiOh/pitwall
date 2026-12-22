import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { initialState } from '../../src/web/js/lib/state.js';
import {
  createUnstarted,
  enteredUnstarted,
  goneUnstarted,
  isUnstarted,
  leftUnstarted,
  unstartedIds,
} from '../../src/web/js/lib/unstarted.js';
import { summary } from './helpers/wire-events.js';

/** @typedef {import('../../src/web/js/lib/state.js').AppState} AppState */
/** @typedef {import('../../src/web/js/lib/state.js').Route} Route */

/**
 * @param {Partial<AppState>} [overrides]
 * @returns {AppState}
 */
const state = (overrides = {}) => ({ ...initialState, ...overrides });

describe('isUnstarted and unstartedIds', () => {
  const sessions = [summary({ id: 'a' }), summary({ id: 'n', started: false })];

  /** @type {Record<string, [string, boolean]>} */
  const cases = {
    'one nothing was sent to': ['n', true],
    'one that started': ['a', false],
    'one that is not live': ['p', false],
  };
  for (const [name, [sessionId, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(isUnstarted(state({ sessions }), sessionId), want));
  }

  it('lists the ones nothing was sent to', () => {
    assert.deepEqual(unstartedIds(state({ sessions })), new Set(['n']));
  });
});

describe('leftUnstarted', () => {
  const sessions = [summary({ id: 'a' }), summary({ id: 'n', started: false })];
  /** @type {Record<string, [import('../../src/web/js/lib/state.js').Route, import('../../src/web/js/lib/state.js').Route, string|null]>} */
  const cases = {
    'leaving one nothing was sent to': [
      { view: 'session', id: 'n' },
      { view: 'session', id: 'a' },
      'n',
    ],
    'going home from it': [{ view: 'session', id: 'n' }, { view: 'home' }, 'n'],
    'staying on it': [{ view: 'session', id: 'n' }, { view: 'session', id: 'n' }, null],
    'leaving one that started': [{ view: 'session', id: 'a' }, { view: 'home' }, null],
    'leaving a past session': [{ view: 'session', id: 'p' }, { view: 'home' }, null],
    'leaving home': [{ view: 'home' }, { view: 'session', id: 'n' }, null],
  };
  for (const [name, [route, next, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(leftUnstarted(state({ route, sessions }), next), want));
  }
});

describe('enteredUnstarted', () => {
  const sessions = [summary({ id: 'a' }), summary({ id: 'n', started: false })];
  /** @type {Record<string, [import('../../src/web/js/lib/state.js').Route, import('../../src/web/js/lib/state.js').Route, string|null]>} */
  const cases = {
    'opening one nothing was sent to': [{ view: 'home' }, { view: 'session', id: 'n' }, 'n'],
    'coming from another session': [
      { view: 'session', id: 'a' },
      { view: 'session', id: 'n' },
      'n',
    ],
    'staying on it': [{ view: 'session', id: 'n' }, { view: 'session', id: 'n' }, null],
    'opening one that started': [{ view: 'home' }, { view: 'session', id: 'a' }, null],
    'going home': [{ view: 'session', id: 'n' }, { view: 'home' }, null],
  };
  for (const [name, [route, next, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(enteredUnstarted(state({ route, sessions }), next), want));
  }
});

describe('goneUnstarted', () => {
  /** @type {Record<string, [Partial<AppState>, boolean]>} */
  const cases = {
    'the one on screen, gone': [{ route: { view: 'session', id: 'n' } }, true],
    'the one on screen, still listed': [
      { route: { view: 'session', id: 'n' }, sessions: [summary({ id: 'n', started: false })] },
      false,
    ],
    'another one, gone': [{ route: { view: 'session', id: 'a' } }, false],
    'home on screen': [{ route: { view: 'home' } }, false],
  };
  for (const [name, [overrides, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(goneUnstarted(state(overrides), new Set(['n'])), want));
  }
});

describe('createUnstarted', () => {
  const sessions = [summary({ id: 'a' }), summary({ id: 'n', started: false })];

  /** @param {Partial<AppState>} overrides */
  function setup(overrides, sendResult = true) {
    let current = state(overrides);
    /** @type {unknown[]} */
    const dispatched = [];
    /** @type {string[]} */
    const log = [];
    const unstarted = createUnstarted({
      getState: () => current,
      dispatch: (action) => dispatched.push(action),
      closeUnstarted: (sessionId) => {
        log.push(`close ${sessionId}`);
        return Promise.reject(new Error('refused'));
      },
      saveDrafts: () => log.push('save'),
      navigate: (hash) => log.push(`navigate ${hash}`),
      send: async (text) => {
        log.push(`send ${text}`);
        return sendResult;
      },
    });
    return {
      unstarted,
      dispatched,
      log,
      /** @param {Partial<AppState>} next */
      setState(next) {
        current = state(next);
      },
    };
  }

  describe('carryNewDraft', () => {
    /** @type {Record<string, [Partial<AppState>, Route, unknown[], string[]]>} */
    const cases = {
      'leaving one nothing was sent to closes it and keeps its text': [
        { route: { view: 'session', id: 'n' }, sessions },
        { view: 'home' },
        [{ type: 'draft/moved', from: 'n', to: 'new' }],
        ['close n', 'save'],
      ],
      'opening one carries the new session text to it': [
        { route: { view: 'home' }, sessions },
        { view: 'session', id: 'n' },
        [{ type: 'draft/moved', from: 'new', to: 'n' }],
        ['save'],
      ],
      'opening one that holds text leaves the text alone': [
        { route: { view: 'home' }, sessions, drafts: { n: 'kept' } },
        { view: 'session', id: 'n' },
        [],
        ['save'],
      ],
      'moving between started sessions does nothing': [
        { route: { view: 'session', id: 'a' }, sessions },
        { view: 'home' },
        [],
        [],
      ],
    };
    for (const [name, [overrides, next, wantActions, wantLog]] of Object.entries(cases)) {
      it(name, () => {
        const { unstarted, dispatched, log } = setup(overrides);
        unstarted.carryNewDraft(next);
        assert.deepEqual(dispatched, wantActions);
        assert.deepEqual(log, wantLog);
      });
    }
  });

  describe('leaveGone', () => {
    it('leaves the page alone while the session is listed', () => {
      const { unstarted, dispatched, setState } = setup({ sessions });
      unstarted.leaveGone();
      setState({ route: { view: 'session', id: 'n' }, sessions });
      assert.equal(unstarted.leaveGone(), false);
      assert.deepEqual(dispatched, []);
    });

    it('moves the text of the gone session to the new session draft', () => {
      const { unstarted, dispatched, log, setState } = setup({
        route: { view: 'session', id: 'n' },
        sessions,
      });
      unstarted.leaveGone();
      setState({ route: { view: 'session', id: 'n' }, sessions: [sessions[0]] });
      assert.equal(unstarted.leaveGone(), true);
      assert.deepEqual(dispatched, [{ type: 'draft/moved', from: 'n', to: 'new' }]);
      assert.deepEqual(log, ['save', 'navigate #/']);
    });
  });

  describe('send', () => {
    it('closes the session of a failed send once the page left it', async () => {
      const { unstarted, log, setState } = setup({ route: { view: 'home' }, sessions }, false);
      setState({ route: { view: 'home' }, sessions });
      assert.equal(await unstarted.send('hi', [], { target: 'n' }), false);
      assert.deepEqual(log, ['send hi', 'close n', 'save']);
    });

    it('keeps the session of a failed send that is on screen', async () => {
      const { unstarted, log } = setup({ route: { view: 'session', id: 'n' }, sessions }, false);
      assert.equal(await unstarted.send('hi', [], { target: 'n' }), false);
      assert.deepEqual(log, ['send hi']);
    });

    it('keeps the session a send is on its way to when the page leaves it', async () => {
      const { unstarted, dispatched, log } = setup(
        { route: { view: 'session', id: 'n' }, sessions },
        true,
      );
      const pending = unstarted.send('hi', [], { target: 'n' });
      unstarted.carryNewDraft({ view: 'home' });
      await pending;
      assert.deepEqual(dispatched, []);
      assert.deepEqual(log, ['send hi']);
    });

    it('sends to the screen session when no target is given', async () => {
      const { unstarted, log } = setup({ sessions }, false);
      assert.equal(await unstarted.send('hi', []), false);
      assert.deepEqual(log, ['send hi']);
    });
  });
});
