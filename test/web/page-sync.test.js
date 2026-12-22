import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SIGNED_OUT } from '../../src/web/js/lib/auth.js';
import { createPageSync } from '../../src/web/js/lib/page-sync.js';
import { STORAGE_KEYS } from '../../src/web/js/lib/storage-keys.js';
import { initialState } from '../../src/web/js/lib/state.js';
import { summary } from './helpers/wire-events.js';

/** @typedef {import('../../src/web/js/lib/state.js').AppState} AppState */

/**
 * @param {Partial<AppState>} [overrides]
 * @param {{hidden?: boolean, followed?: boolean, change?: 'removed'|'changed'|'same'}} [options]
 */
function setup(overrides = {}, { hidden = false, followed = false, change = 'same' } = {}) {
  /** @type {string[]} */
  const log = [];
  /** @type {unknown[]} */
  const dispatched = [];
  const sync = createPageSync({
    getState: () => ({ ...initialState, ...overrides }),
    dispatch: (action) => dispatched.push(action),
    isHidden: () => hidden,
    settings: {
      follow: () => followed,
      saveFolded: () => log.push('saveFolded'),
    },
    auth: { sync: () => change },
    signOut: (message) => log.push(`signOut ${message}`),
    restartStream: () => log.push('restart'),
    connect: (input) => log.push(`connect ${input}`),
    saveDrafts: () => log.push('saveDrafts'),
    syncThemeColor: () => log.push('themeColor'),
    updateChrome: ({ title, icon }) => log.push(`chrome ${title} ${icon}`),
    closeStaleNotifications: (stillNeeded) => log.push(`stale ${stillNeeded('a', undefined)}`),
  });
  return { sync, log, dispatched };
}

const seenSession = {
  route: /** @type {const} */ ({ view: 'session', id: 'a' }),
  attention: ['a'],
  sessions: [summary({ id: 'a' })],
};

describe('createPageSync', () => {
  describe('clearSeenAttention', () => {
    /** @type {Record<string, [Partial<AppState>, boolean, unknown[]]>} */
    const cases = {
      'a session on screen that needs attention': [
        seenSession,
        false,
        [{ type: 'attention/cleared', sessionId: 'a' }],
      ],
      'a tab in the background': [seenSession, true, []],
      'another session needing attention': [{ ...seenSession, attention: ['b'] }, false, []],
      'the home view': [{ attention: ['a'] }, false, []],
    };
    for (const [name, [overrides, hidden, want]] of Object.entries(cases)) {
      it(name, () => {
        const { sync, dispatched } = setup(overrides, { hidden });
        sync.clearSeenAttention();
        assert.deepEqual(dispatched, want);
      });
    }
  });

  describe('retryRefusedStream', () => {
    /** @type {Record<string, [Partial<AppState>, boolean, string[]]>} */
    const cases = {
      'a refused stream in view': [{ connection: 'refused' }, false, ['restart']],
      'a refused stream in the background': [{ connection: 'refused' }, true, []],
      'a stream that is fine': [{ connection: 'open' }, false, []],
    };
    for (const [name, [overrides, hidden, want]] of Object.entries(cases)) {
      it(name, () => {
        const { sync, log } = setup(overrides, { hidden });
        sync.retryRefusedStream();
        assert.deepEqual(log, want);
      });
    }
  });

  describe('followOtherTabs', () => {
    const token = { key: STORAGE_KEYS.token, newValue: null };
    /** @type {Record<string, [{key: string|null, newValue: string|null}, Partial<AppState>, {followed?: boolean, change?: 'removed'|'changed'|'same'}, string[]]>} */
    const cases = {
      'a setting of the table': [{ key: 'x', newValue: 'y' }, {}, { followed: true }, []],
      'a key of no concern': [{ key: 'other', newValue: 'y' }, {}, {}, []],
      'the token removed while ready': [
        token,
        { boot: 'ready' },
        { change: 'removed' },
        [`signOut ${SIGNED_OUT}`],
      ],
      'the token changed while ready': [
        token,
        { boot: 'ready' },
        { change: 'changed' },
        ['restart'],
      ],
      'the token changed on the login screen': [token, {}, { change: 'changed' }, ['connect null']],
      'the token unchanged': [token, { boot: 'ready' }, { change: 'same' }, []],
      'the whole storage cleared': [
        { key: null, newValue: null },
        { boot: 'ready' },
        { change: 'removed' },
        [`signOut ${SIGNED_OUT}`],
      ],
    };
    for (const [name, [event, overrides, options, want]] of Object.entries(cases)) {
      it(name, () => {
        const { sync, log } = setup(overrides, options);
        sync.followOtherTabs(event);
        assert.deepEqual(log, want);
      });
    }
  });

  describe('onVisibilityChange', () => {
    it('saves the drafts when the tab goes to the background', () => {
      const { sync, log } = setup({}, { hidden: true });
      sync.onVisibilityChange();
      assert.deepEqual(log, ['saveDrafts']);
    });

    it('retries a refused stream when the tab comes back', () => {
      const { sync, log } = setup({ connection: 'refused' });
      sync.onVisibilityChange();
      assert.deepEqual(log, ['restart']);
    });
  });

  describe('onStoreChange', () => {
    it('titles the tab with the session on screen and its need for attention', () => {
      const { sync, log } = setup({
        ...seenSession,
        info: undefined,
        sessions: [summary({ id: 'a', title: 'Fix it' })],
      });
      sync.onStoreChange();
      assert.deepEqual(log, [
        'stale true',
        'saveFolded',
        'chrome (1) pitwall · Fix it alert',
        'themeColor',
      ]);
    });

    it('counts the busy sessions on the home view', () => {
      const { sync, log } = setup({
        sessions: [summary({ id: 'a', status: 'running' }), summary({ id: 'b', status: 'idle' })],
      });
      sync.onStoreChange();
      assert.equal(log.includes('chrome ● pitwall busy'), true);
    });
  });
});
