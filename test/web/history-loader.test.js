import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createHistoryLoader } from '../../src/web/js/lib/history-loader.js';
import { initialState } from '../../src/web/js/lib/state.js';
import { ApiError } from '../../src/web/js/net/api.js';
import { summary } from './helpers/wire-events.js';

/** @typedef {import('../../src/web/js/lib/state.js').AppState} AppState */

/**
 * @param {Partial<AppState>} overrides
 * @param {() => Promise<any>} historyOf
 */
function setup(overrides, historyOf) {
  /** @type {string[]} */
  const loaded = [];
  /** @type {{type: string, [key: string]: unknown}[]} */
  const dispatched = [];
  const loader = createHistoryLoader({
    historyOf: (sessionId) => {
      loaded.push(sessionId);
      return historyOf();
    },
    getState: () => ({ ...initialState, ...overrides }),
    dispatch: (action) => dispatched.push(action),
  });
  return { loader, loaded, dispatched };
}

const never = () => new Promise(() => {});

describe('createHistoryLoader', () => {
  describe('load', () => {
    /** @type {Record<string, [Error, string]>} */
    const failures = {
      'a session the server does not know': [
        new ApiError(404, 'not_found', 'gone'),
        'Session not found',
      ],
      'any other failure': [new ApiError(500, 'internal', 'broke'), 'broke'],
    };
    for (const [name, [error, message]] of Object.entries(failures)) {
      it(`shows the message of ${name}`, async () => {
        const { loader, dispatched } = setup({}, async () => {
          throw error;
        });
        await loader.load('past');
        assert.deepEqual(dispatched, [
          { type: 'history/loading', sessionId: 'past' },
          { type: 'history/loaded', sessionId: 'past', value: { error: message } },
        ]);
      });
    }

    it('stores the transcript it fetched', async () => {
      const { loader, dispatched } = setup({}, async () => ({
        session: { cwd: '/w' },
        events: [],
        trimmed: false,
      }));
      await loader.load('past');
      assert.equal(dispatched[1].type, 'history/loaded');
      assert.equal(dispatched[1].sessionId, 'past');
    });
  });

  describe('a retry while the first load is still on its way', () => {
    /** @param {string} cwd */
    const answer = (cwd) => ({ session: { cwd, harness: 'pi' }, events: [], trimmed: false });

    /**
     * @returns {{loader: ReturnType<typeof createHistoryLoader>, dispatched: {type: string, [key: string]: unknown}[], settle: ((call: number, value: unknown, succeeds?: boolean) => void)}}
     */
    function twoLoads() {
      /** @type {{resolve: (value: unknown) => void, reject: (err: unknown) => void}[]} */
      const calls = [];
      const { loader, dispatched } = setup(
        {},
        () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
      );
      return {
        loader,
        dispatched,
        settle: (call, value, succeeds = true) =>
          succeeds ? calls[call].resolve(value) : calls[call].reject(value),
      };
    }

    /** @type {Record<string, [number, boolean][]>} */
    const orders = {
      'the older one answers last': [
        [1, true],
        [0, true],
      ],
      'the older one fails last': [
        [1, true],
        [0, false],
      ],
      'the older one answers first': [
        [0, true],
        [1, true],
      ],
    };
    for (const [name, steps] of Object.entries(orders)) {
      it(`keeps the answer of the newest load when ${name}`, async () => {
        const { loader, dispatched, settle } = twoLoads();
        const first = loader.load('past');
        const second = loader.load('past');
        for (const [call, succeeds] of steps) {
          settle(call, succeeds ? answer(`/call${call}`) : new Error('late'), succeeds);
          await Promise.resolve();
        }
        await Promise.all([first, second]);
        const loaded = dispatched.filter((action) => action.type === 'history/loaded');
        assert.equal(loaded.length, 1);
        assert.equal(/** @type {any} */ (loaded[0].value).cwd, '/call1');
      });
    }
  });

  describe('ensureRouteData', () => {
    const seen = { snapshot: /** @type {const} */ ('seen') };
    /** @type {Record<string, [Partial<AppState>, string[]]>} */
    const cases = {
      'a past session without a transcript': [
        { ...seen, route: { view: 'session', id: 'past' } },
        ['past'],
      ],
      'before the live list is known': [{ route: { view: 'session', id: 'past' } }, []],
      'a live session': [
        { ...seen, route: { view: 'session', id: 'a' }, sessions: [summary({ id: 'a' })] },
        [],
      ],
      'a transcript already held': [
        {
          ...seen,
          route: { view: 'session', id: 'past' },
          history: { past: { error: 'x' } },
        },
        [],
      ],
      home: [{ ...seen, route: { view: 'home' } }, []],
    };
    for (const [name, [overrides, want]] of Object.entries(cases)) {
      it(`loads for ${name}: ${want.length > 0}`, () => {
        const { loader, loaded } = setup(overrides, never);
        loader.ensureRouteData();
        assert.deepEqual(loaded, want);
      });
    }
  });

  it('retries after forgetting what it held', () => {
    const { loader, loaded, dispatched } = setup({}, never);
    loader.retry('past');
    assert.deepEqual(loaded, ['past']);
    assert.deepEqual(
      dispatched.map((action) => action.type),
      ['history/invalidated', 'history/loading'],
    );
  });
});
