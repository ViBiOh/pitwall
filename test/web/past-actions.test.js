import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createPastActions } from '../../src/web/js/lib/past-actions.js';
import { initialState } from '../../src/web/js/lib/state.js';
import { ApiError } from '../../src/web/js/net/api.js';
import { summary } from './helpers/wire-events.js';

/** @typedef {import('../../src/web/js/lib/state.js').AppState} AppState */

const refused = new ApiError(500, 'internal', 'refused');
const recent = new ApiError(409, 'recently_active', 'recent');
const unknown = new ApiError(404, 'not_found', 'unknown');
const item = { id: 'p', title: 'past', cwd: '/w' };

/**
 * @param {Partial<AppState>} [overrides]
 * @param {Record<string, Error>} [failures] by api method
 */
function setup(overrides = {}, failures = {}) {
  /** @type {string[]} */
  const log = [];
  /** @param {string} name */
  const call =
    (name) =>
    async (/** @type {unknown[]} */ ...args) => {
      log.push([name, ...args].join(' '));
      if (failures[name]) {
        throw failures[name];
      }
      return { count: 2, ids: ['x', 'y'] };
    };
  const actions = createPastActions({
    api: /** @type {any} */ ({
      archiveSession: call('archive'),
      close: call('close'),
      deleteSession: call('delete'),
      cleanup: call('cleanup'),
      renameSession: call('rename'),
    }),
    getState: () => ({
      ...initialState,
      past: { ...initialState.past, items: [/** @type {any} */ (item)] },
      ...overrides,
    }),
    toast: (text, options) =>
      log.push(`toast ${text}${options ? ` ${JSON.stringify(options)}` : ''}`),
    fail: (err) => log.push(`fail ${err instanceof Error ? err.message : ''}`),
    reloadPast: () => log.push('reload'),
    refreshInfo: () => log.push('info'),
    recentlyActiveText: () => 'recently active',
    forgetSessions: (ids) => log.push(`forget ${ids.join()}`),
    closeDialog: () => log.push('closeDialog'),
    endRename: () => log.push('endRename'),
  });
  return { actions, log };
}

describe('createPastActions', () => {
  describe('archiveSession', () => {
    /** @type {Record<string, [boolean, Record<string, Error>, string[]]>} */
    const cases = {
      archived: [
        true,
        {},
        ['archive p true false', 'reload', 'toast Session archived {"undoId":"p"}'],
      ],
      restored: [false, {}, ['archive p false false', 'reload', 'toast Session restored']],
      'refused as recently active': [
        true,
        { archive: recent },
        ['archive p true false', 'toast recently active {"forceId":"p"}', 'reload'],
      ],
      failed: [true, { archive: refused }, ['archive p true false', 'fail refused', 'reload']],
    };
    for (const [name, [archived, failures, want]] of Object.entries(cases)) {
      it(name, async () => {
        const { actions, log } = setup({}, failures);
        await actions.archiveSession(/** @type {any} */ (item), archived);
        assert.deepEqual(log, want);
      });
    }
  });

  it('forces the archive of a listed session', async () => {
    const { actions, log } = setup();
    await actions.forceArchive('p');
    assert.equal(log[0], 'archive p true true');
  });

  it('forces nothing for a session that is not listed', async () => {
    const { actions, log } = setup();
    await actions.forceArchive('other');
    assert.deepEqual(log, []);
  });

  describe('undoArchive', () => {
    it('restores and reloads', async () => {
      const { actions, log } = setup();
      await actions.undoArchive('p');
      assert.deepEqual(log, ['archive p false false', 'reload', 'toast Session restored']);
    });

    it('reports a failure and still reloads', async () => {
      const { actions, log } = setup({}, { archive: refused });
      await actions.undoArchive('p');
      assert.deepEqual(log, ['archive p false false', 'fail refused', 'reload']);
    });
  });

  describe('deleteSession', () => {
    const deleted = ['closeDialog', 'forget p', 'reload', 'info', 'toast Session deleted'];
    const live = { sessions: [summary({ id: 'p' })] };
    /** @type {Record<string, [Partial<AppState>, boolean, Record<string, Error>, unknown, string[]]>} */
    const cases = {
      'a past session': [{}, false, {}, null, ['delete p false', ...deleted]],
      'a live session closes first and forces': [
        live,
        false,
        {},
        null,
        ['close p', 'delete p true', ...deleted],
      ],
      'one the server no longer knows': [
        {},
        false,
        { delete: unknown },
        null,
        ['delete p false', ...deleted],
      ],
      'a refused close': [
        live,
        false,
        { close: refused },
        { recent: false, message: 'refused' },
        ['close p'],
      ],
      'a recently active session': [
        {},
        false,
        { delete: recent },
        { recent: true, message: 'recently active' },
        ['delete p false'],
      ],
      'any other failure': [
        {},
        true,
        { delete: refused },
        { recent: false, message: 'refused' },
        ['delete p true'],
      ],
    };
    for (const [name, [overrides, force, failures, want, wantLog]] of Object.entries(cases)) {
      it(name, async () => {
        const { actions, log } = setup(overrides, failures);
        assert.deepEqual(await actions.deleteSession('p', force), want);
        assert.deepEqual(log, wantLog);
      });
    }
  });

  describe('cleanup', () => {
    const body = /** @type {const} */ ({ action: 'delete', olderThanDays: 30 });

    it('previews the count', async () => {
      const { actions } = setup();
      assert.deepEqual(await actions.previewCleanup(body), { count: 2 });
    });

    it('previews a failure as its message', async () => {
      const { actions } = setup({}, { cleanup: refused });
      assert.deepEqual(await actions.previewCleanup(body), { error: 'refused' });
    });

    it('forgets the deleted sessions once run', async () => {
      const { actions, log } = setup();
      assert.equal(await actions.runCleanup(body), null);
      assert.deepEqual(log.slice(0, 4), [
        'cleanup [object Object]',
        'closeDialog',
        'forget x,y',
        'reload',
      ]);
      assert.equal(log.at(-1)?.startsWith('toast '), true);
    });

    it('forgets nothing when archiving', async () => {
      const { actions, log } = setup();
      await actions.runCleanup({ ...body, action: 'archive' });
      assert.equal(
        log.some((entry) => entry.startsWith('forget')),
        false,
      );
    });

    it('answers the message of a failed run', async () => {
      const { actions, log } = setup({}, { cleanup: refused });
      assert.equal(await actions.runCleanup(body), 'refused');
      assert.equal(log.length, 1);
    });
  });

  describe('renameSession', () => {
    /** @type {Record<string, [Partial<AppState>, Record<string, Error>, unknown, string[]]>} */
    const cases = {
      'a past session reloads the list': [{}, {}, null, ['rename p t', 'endRename', 'reload']],
      'a live session leaves the list': [
        { sessions: [summary({ id: 'p' })] },
        {},
        null,
        ['rename p t', 'endRename'],
      ],
      'a failure': [{}, { rename: refused }, 'refused', ['rename p t']],
    };
    for (const [name, [overrides, failures, want, wantLog]] of Object.entries(cases)) {
      it(name, async () => {
        const { actions, log } = setup(overrides, failures);
        assert.equal(await actions.renameSession('p', 't'), want);
        assert.deepEqual(log, wantLog);
      });
    }
  });
});
