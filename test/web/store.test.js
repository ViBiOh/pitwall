import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { initialState, KEPT_ON_RESET } from '../../src/web/js/lib/state.js';
import { createStore, reducer } from '../../src/web/js/lib/store.js';
import { run } from './dom/state.js';
import { event, resetCounter, summary, task } from './helpers/wire-events.js';
import { CLAUDE_HARNESS, PI_HARNESS, serverInfo } from './helpers/server-info.js';

/**
 * @param {string} sessionId
 * @param {string} frameId
 * @param {import('../../src/protocol.js').SessionEvent} next
 * @returns {import('../../src/web/js/lib/state.js').Action}
 */
const streamed = (sessionId, frameId, next) => ({
  type: 'stream/events',
  sessionId,
  entries: [{ event: next, frameId }],
});

const info = serverInfo({
  version: '0.1.0',
  permissionModes: ['default', 'plan'],
  defaultPermissionMode: 'plan',
});

describe('store reducer', () => {
  beforeEach(resetCounter);

  it('boots through login to ready', () => {
    const login = run([{ type: 'boot/login', error: 'nope' }]);
    assert.deepEqual([login.boot, login.loginError], ['login', 'nope']);
    const ready = run(
      [
        { type: 'info/loaded', info, preferredMode: null, preferredHarness: null },
        { type: 'boot/ready' },
      ],
      login,
    );
    assert.deepEqual([ready.boot, ready.loginError, ready.draftMode], ['ready', null, 'plan']);
  });

  it('keeps the snapshot across a reconnect so the next change still notifies', () => {
    const seen = run([{ type: 'stream/sessions', sessions: [summary()] }]);
    const reconnected = run(
      [
        { type: 'connection/changed', value: 'reconnecting' },
        { type: 'connection/changed', value: 'connecting' },
      ],
      seen,
    );
    assert.equal(reconnected.snapshot, 'seen');
    assert.deepEqual(reconnected.sessions, [summary()]);
  });

  it('keeps the plan quota of the last sessions frame', () => {
    const quota = { fiveHour: { percent: 42, resetsAt: null }, week: null, models: [] };
    const next = run([{ type: 'stream/sessions', sessions: [], quota }]);
    assert.deepEqual(next.quota, quota);
    assert.equal(run([{ type: 'stream/sessions', sessions: [] }], next).quota, null);
  });

  it('records a refused stream without dropping what was seen', () => {
    const next = run([
      { type: 'stream/sessions', sessions: [summary()] },
      { type: 'connection/changed', value: 'refused' },
    ]);
    assert.equal(next.connection, 'refused');
    assert.equal(next.snapshot, 'seen');
  });

  it('keeps the snapshot while the stream is open', () => {
    const next = run([
      { type: 'stream/sessions', sessions: [summary()] },
      { type: 'connection/changed', value: 'open' },
    ]);
    assert.equal(next.snapshot, 'seen');
  });

  it('routes events into per session transcripts and tracks frame ids', () => {
    const next = run([
      {
        type: 'stream/reset',
        sessionId: 's1',
        data: { sessionId: 's1', logId: 'log1', trimmed: false },
      },
      streamed(
        's1',
        'log1-1',
        event('text', { blockId: 'b', parentToolUseId: null, uuid: 'u', text: 'hi' }, 1),
      ),
    ]);
    assert.deepEqual(next.live.s1.order, ['b:b']);
    assert.equal(next.lastEventIds.s1, 'log1-1');
  });

  it('a reset forgets the last event id', () => {
    const withId = run([streamed('s1', 'x-1', event('notice', { level: 'info', text: 'a' }, 1))]);
    const reset = run(
      [
        {
          type: 'stream/reset',
          sessionId: 's1',
          data: { sessionId: 's1', logId: 'new', trimmed: false },
        },
      ],
      withId,
    );
    assert.equal(reset.lastEventIds.s1, undefined);
  });

  it('applies progress only to known transcripts', () => {
    assert.equal(
      run([
        { type: 'stream/progress', sessionId: 'x', data: { toolUseId: 't', elapsedSeconds: 1 } },
      ]),
      initialState,
    );
  });

  it('drops a session on gone', () => {
    const next = run([
      streamed('s1', 'a-1', event('notice', { level: 'info', text: 'a' }, 1)),
      { type: 'stream/gone', sessionId: 's1' },
    ]);
    assert.deepEqual([next.live, next.lastEventIds], [{}, {}]);
  });

  it('drops live transcripts when the server boot id changes', () => {
    const live = run([
      { type: 'stream/hello', bootId: 'one', protocol: 1, version: '0.1.0' },
      streamed('s1', 'a-1', event('notice', { level: 'info', text: 'a' }, 1)),
    ]);
    const same = run(
      [{ type: 'stream/hello', bootId: 'one', protocol: 1, version: '0.1.0' }],
      live,
    );
    assert.ok(same.live.s1);
    const restarted = run(
      [{ type: 'stream/hello', bootId: 'two', protocol: 1, version: '0.1.0' }],
      live,
    );
    assert.deepEqual([restarted.live, restarted.lastEventIds, restarted.bootId], [{}, {}, 'two']);
  });

  it('knows which session the open stream has replayed, until the next stream says hello', () => {
    const hello = /** @type {const} */ ({
      type: 'stream/hello',
      bootId: 'one',
      protocol: 1,
      version: '0.1.0',
    });
    const replayed = run([hello, { type: 'stream/replayed', sessionId: 's1' }]);
    assert.equal(replayed.replayed, 's1');
    assert.equal(run([hello], replayed).replayed, null);
  });

  it('changes route and closes the drawer', () => {
    const open = run([{ type: 'ui/open', name: 'drawer', open: true }]);
    const next = run([{ type: 'route/changed', value: { view: 'session', id: 's1' } }], open);
    assert.deepEqual([next.route, next.ui.drawerOpen], [{ view: 'session', id: 's1' }, false]);
  });

  it('pages the past list', () => {
    const one = {
      id: 'a',
      harness: 'claude',
      cwd: '/work',
      title: 'A',
      lastModified: 1,
      createdAt: null,
      gitBranch: null,
      recentlyActive: false,
      archived: false,
    };
    const two = { ...one, id: 'b' };
    const first = run([
      { type: 'past/loading' },
      {
        type: 'past/loaded',
        cwd: null,
        archived: false,
        items: [one],
        hasMore: true,
        nextOffset: 1,
        append: false,
      },
    ]);
    assert.deepEqual(
      [first.past.loading, first.past.hasMore, first.past.nextOffset],
      [false, true, 1],
    );
    const more = run(
      [
        {
          type: 'past/loaded',
          cwd: null,
          archived: false,
          items: [two],
          hasMore: false,
          nextOffset: 2,
          append: true,
        },
      ],
      first,
    );
    assert.deepEqual(
      more.past.items.map((item) => item.id),
      ['a', 'b'],
    );
    const refreshed = run(
      [
        {
          type: 'past/loaded',
          cwd: null,
          archived: false,
          items: [two],
          hasMore: false,
          nextOffset: 1,
          append: false,
        },
      ],
      more,
    );
    assert.deepEqual(
      refreshed.past.items.map((item) => item.id),
      ['b'],
    );
  });

  describe('past list loading', () => {
    const page = (/** @type {string[]} */ ids, append = false) =>
      /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
        type: 'past/loaded',
        cwd: null,
        archived: false,
        items: ids.map((sessionId) => ({
          id: sessionId,
          cwd: '/work',
          title: sessionId,
          lastModified: 1,
          createdAt: null,
          gitBranch: null,
          recentlyActive: false,
          archived: false,
        })),
        hasMore: true,
        nextOffset: ids.length,
        append,
      });

    it('adds a page without repeating sessions that moved between pages', () => {
      const next = run([page(['a', 'b']), page(['b', 'c'], true)]);
      assert.deepEqual(
        next.past.items.map((item) => item.id),
        ['a', 'b', 'c'],
      );
    });

    it('keeps the list and stops loading after a failure', () => {
      const next = run([page(['a']), { type: 'past/loading' }, { type: 'past/failed' }]);
      assert.equal(next.past.loading, false);
      assert.deepEqual(
        next.past.items.map((item) => item.id),
        ['a'],
      );
    });
  });

  describe('project filter', () => {
    /** @param {string|null} cwd */
    const loaded = (cwd) =>
      /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
        type: 'past/loaded',
        cwd,
        archived: false,
        items: [],
        hasMore: true,
        nextOffset: 7,
        append: false,
      });

    it('empties the past list when the filter changes', () => {
      const before = run([loaded(null)]);
      const next = run([{ type: 'filter/changed', value: '/work/a' }], before);
      assert.equal(next.projectFilter, '/work/a');
      assert.deepEqual(next.past, { items: [], hasMore: false, nextOffset: 0, loading: false });
    });

    it('drops a page that was requested under another filter', () => {
      const filtered = run([{ type: 'filter/changed', value: '/work/a' }]);
      assert.equal(run([loaded(null)], filtered), filtered);
      assert.equal(run([loaded('/work/b')], filtered), filtered);
      assert.equal(run([loaded('/work/a')], filtered).past.nextOffset, 7);
    });

    it('accepts a page again once the filter is cleared', () => {
      const cleared = run([
        { type: 'filter/changed', value: '/work/a' },
        { type: 'filter/changed', value: null },
      ]);
      assert.equal(run([loaded(null)], cleared).past.nextOffset, 7);
    });
  });

  describe('sessions that are no longer live', () => {
    const live = (/** @type {string} */ sessionId) =>
      streamed(sessionId, `${sessionId}-1`, event('notice', { level: 'info', text: 'a' }, 1));

    /** @param {string[]} ids */
    const frame = (ids) =>
      /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
        type: 'stream/sessions',
        sessions: ids.map((sessionId) => summary({ id: sessionId })),
      });

    it('forgets their transcript, tasks, last event id and attention badge', () => {
      const busy = run([
        frame(['a', 'b']),
        live('a'),
        live('b'),
        { type: 'stream/tasks', sessionId: 'a', tasks: [task()] },
        { type: 'stream/tasks', sessionId: 'b', tasks: [task()] },
        { type: 'attention/added', ids: ['a', 'b'] },
      ]);
      const next = run([frame(['b'])], busy);
      assert.deepEqual(Object.keys(next.live), ['b']);
      assert.deepEqual(Object.keys(next.tasks), ['b']);
      assert.deepEqual(Object.keys(next.lastEventIds), ['b']);
      assert.deepEqual(next.attention, ['b']);
    });

    it('keeps the same objects when nothing was pruned', () => {
      const busy = run([
        frame(['a']),
        live('a'),
        { type: 'stream/tasks', sessionId: 'a', tasks: [task()] },
        { type: 'attention/added', ids: ['a'] },
      ]);
      const next = run([frame(['a'])], busy);
      assert.equal(next.live, busy.live);
      assert.equal(next.tasks, busy.tasks);
      assert.equal(next.lastEventIds, busy.lastEventIds);
      assert.equal(next.attention, busy.attention);
    });
  });

  describe('history cache', () => {
    /** @param {number} count */
    const loaded = (count) =>
      Array.from({ length: count }, (_unused, index) => [
        /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
          type: 'history/loading',
          sessionId: `h${index}`,
        }),
        /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
          type: 'history/loaded',
          sessionId: `h${index}`,
          value: { error: 'x' },
        }),
      ]).flat();

    it('keeps the most recently loaded sessions only', () => {
      const next = run(loaded(12));
      assert.deepEqual(Object.keys(next.history), [
        'h4',
        'h5',
        'h6',
        'h7',
        'h8',
        'h9',
        'h10',
        'h11',
      ]);
    });

    it('never evicts the session on screen', () => {
      const next = run([
        { type: 'route/changed', value: { view: 'session', id: 'h0' } },
        ...loaded(12),
      ]);
      assert.equal(Object.keys(next.history).length, 8);
      assert.ok('h0' in next.history);
      assert.ok('h11' in next.history);
    });
  });

  describe('server version', () => {
    /** @type {Record<string, [number, string, boolean]>} */
    const cases = {
      'the same version and protocol': [1, '0.1.0', false],
      'a newer server version': [1, '0.2.0', true],
      'another protocol': [2, '0.1.0', true],
    };
    for (const [name, [protocol, version, outdated]] of Object.entries(cases)) {
      it(`${outdated ? 'flags' : 'accepts'} ${name}`, () => {
        const next = run([
          { type: 'info/loaded', info, preferredMode: null, preferredHarness: null },
          { type: 'stream/hello', bootId: 'b1', protocol, version },
        ]);
        assert.equal(next.outdated, outdated);
      });
    }

    it('judges the version of the page, not what a later refresh reports', () => {
      const next = run([
        { type: 'info/loaded', info, preferredMode: null, preferredHarness: null },
        { type: 'info/refreshed', info: { ...info, version: '0.2.0' } },
        { type: 'stream/hello', bootId: 'b1', protocol: 1, version: '0.2.0' },
      ]);
      assert.equal(next.outdated, true);
    });

    it('does not flag a version before the page knows its own', () => {
      const next = run([{ type: 'stream/hello', bootId: 'b1', protocol: 1, version: '9' }]);
      assert.equal(next.outdated, false);
    });
  });

  describe('sign out', () => {
    it('forgets everything but the server name, the drafts, the theme, the folded projects and the sidebar width', () => {
      const before = run([
        { type: 'info/loaded', info, preferredMode: null, preferredHarness: null },
        { type: 'name/restored', value: 'devbox' },
        { type: 'stream/sessions', sessions: [summary()] },
        { type: 'draft/changed', key: 's1', text: 'hello' },
        { type: 'theme/changed', value: 'christmas' },
        { type: 'folded/changed', value: ['/w/a'] },
        { type: 'sidebar/resized', value: 320 },
        { type: 'boot/ready' },
      ]);
      const next = run([{ type: 'app/reset', error: 'bye' }], before);
      assert.deepEqual(next.folded, ['/w/a']);
      assert.equal(next.sidebarWidth, 320);
      assert.deepEqual(
        [
          next.boot,
          next.loginError,
          next.lastName,
          next.drafts,
          next.sessions,
          next.info,
          next.theme,
        ],
        ['login', 'bye', 'devbox', { s1: 'hello' }, [], null, 'christmas'],
      );
    });

    it('keeps exactly the listed fields and resets every other one', () => {
      const marked = Object.fromEntries(
        Object.keys(initialState).map((key) => [key, `marked ${key}`]),
      );
      const next = /** @type {Record<string, unknown>} */ (
        run([{ type: 'app/reset', error: null }], /** @type {any} */ (marked))
      );
      const kept = Object.keys(next).filter((key) => next[key] === `marked ${key}`);
      assert.deepEqual(kept.sort(), [...KEPT_ON_RESET].sort());
    });
  });

  describe('local changes of session data', () => {
    it('adopts a created session at the front without duplicating it', () => {
      const first = summary({ id: 's1' });
      const created = summary({ id: 's2' });
      const before = run([{ type: 'stream/sessions', sessions: [first, created] }]);
      const next = run([{ type: 'session/adopted', session: created }], before);
      assert.deepEqual(next.sessions, [created, first]);
      assert.equal(next.snapshot, 'seen');
    });

    it('stores the servers of an MCP call like those of a frame', () => {
      const servers = [{ name: 'files', status: 'connected', tools: [] }];
      const next = run([
        {
          type: 'mcp/loaded',
          sessionId: 's1',
          servers: /** @type {any} */ (servers),
        },
      ]);
      assert.deepEqual(next.mcp, { s1: servers });
    });

    it('drops the stream data and the cached history of a session, and no other', () => {
      const before = run([
        { type: 'stream/sessions', sessions: [summary({ id: 's1' }), summary({ id: 's2' })] },
        { type: 'stream/replayed', sessionId: 's1' },
        { type: 'history/loading', sessionId: 's1' },
        { type: 'history/loading', sessionId: 's2' },
        {
          type: 'stream/models',
          sessionId: 's1',
          models: [{ value: 'm', resolved: null, name: 'M', description: '', efforts: [] }],
        },
        {
          type: 'stream/models',
          sessionId: 's2',
          models: [{ value: 'm', resolved: null, name: 'M', description: '', efforts: [] }],
        },
      ]);
      const next = run([{ type: 'session/dropped', sessionId: 's1' }], before);
      assert.deepEqual(Object.keys(next.models), ['s2']);
      assert.deepEqual(Object.keys(next.history), ['s2']);
    });

    it('keeps the cached history when the server boots again', () => {
      const before = run([
        { type: 'stream/hello', bootId: 'a', protocol: 1, version: '1' },
        { type: 'history/loading', sessionId: 'h' },
        {
          type: 'stream/models',
          sessionId: 's1',
          models: [{ value: 'm', resolved: null, name: 'M', description: '', efforts: [] }],
        },
        { type: 'stream/hello', bootId: 'b', protocol: 1, version: '1' },
      ]);
      assert.deepEqual([before.models, Object.keys(before.history)], [{}, ['h']]);
    });
  });

  describe('drafts', () => {
    it('drops the drafts of sessions that are gone', () => {
      const next = run([
        { type: 'draft/changed', key: 'a', text: '1' },
        { type: 'draft/changed', key: 'b', text: '2' },
        { type: 'draft/dropped', keys: ['a', 'zzz'] },
      ]);
      assert.deepEqual(next.drafts, { b: '2' });
    });

    it('keeps the same state when there is nothing to drop', () => {
      const before = run([{ type: 'draft/changed', key: 'a', text: '1' }]);
      assert.equal(run([{ type: 'draft/dropped', keys: ['x'] }], before), before);
    });

    it('moves a draft over the one of another key, and keeps the state without text to move', () => {
      const before = run([
        { type: 'draft/changed', key: 'n1', text: 'half written' },
        { type: 'draft/changed', key: 'new', text: 'older' },
        { type: 'draft/changed', key: 'n2', text: '' },
      ]);
      assert.deepEqual(run([{ type: 'draft/moved', from: 'n1', to: 'new' }], before).drafts, {
        new: 'half written',
        n2: '',
      });
      for (const from of ['n2', 'x']) {
        assert.equal(run([{ type: 'draft/moved', from, to: 'new' }], before), before, from);
      }
    });
  });

  describe('archived toggle', () => {
    /** @param {boolean} archived */
    const loaded = (archived) =>
      /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
        type: 'past/loaded',
        cwd: null,
        archived,
        items: [],
        hasMore: true,
        nextOffset: 7,
        append: false,
      });

    it('empties the past list when the toggle changes', () => {
      const before = run([loaded(false)]);
      const next = run([{ type: 'archived/changed', value: true }], before);
      assert.equal(next.showArchived, true);
      assert.deepEqual(next.past, { items: [], hasMore: false, nextOffset: 0, loading: false });
    });

    it('drops a page that was requested under the other setting', () => {
      const shown = run([{ type: 'archived/changed', value: true }]);
      assert.equal(run([loaded(false)], shown), shown);
      assert.equal(run([loaded(true)], shown).past.nextOffset, 7);
      assert.equal(run([loaded(false)]).past.nextOffset, 7);
    });
  });

  describe('dialog and undo toast', () => {
    const dialog = { kind: /** @type {const} */ ('cleanup'), cwd: '/work/a' };

    it('opens and closes the dialog', () => {
      const open = run([{ type: 'ui/dialog', value: dialog }]);
      assert.deepEqual(open.ui.dialog, dialog);
      assert.equal(run([{ type: 'ui/dialog', value: null }], open).ui.dialog, null);
    });

    /** @type {Record<string, [import('../../src/web/js/lib/state.js').Action[], string|null, string|null]>} */
    const cases = {
      'a plain toast has no undo': [[{ type: 'ui/toast', message: 'hi' }], 'hi', null],
      'an undo toast remembers the session': [
        [{ type: 'ui/toast', message: 'Archived', undoId: 's1' }],
        'Archived',
        's1',
      ],
      'a following plain toast drops the undo': [
        [
          { type: 'ui/toast', message: 'Archived', undoId: 's1' },
          { type: 'ui/toast', message: 'hi' },
        ],
        'hi',
        null,
      ],
      'clearing the toast drops the undo': [
        [
          { type: 'ui/toast', message: 'Archived', undoId: 's1' },
          { type: 'ui/toast', message: null },
        ],
        null,
        null,
      ],
    };
    for (const [name, [actions, toast, undoId]] of Object.entries(cases)) {
      it(name, () => {
        const next = run(actions);
        assert.deepEqual([next.ui.toast, next.ui.undoId], [toast, undoId]);
      });
    }
  });

  describe('permission mode preference', () => {
    /** @type {Record<string, [string|null, string]>} */
    const cases = {
      'no preference uses the server default': [null, 'plan'],
      'a remembered mode wins': ['default', 'default'],
      'a mode the server does not offer falls back': ['bypassPermissions', 'plan'],
      'an unknown value falls back': ['whatever', 'plan'],
    };
    for (const [name, [preferred, want]] of Object.entries(cases)) {
      it(name, () => {
        const next = run([
          { type: 'info/loaded', info, preferredMode: preferred, preferredHarness: null },
        ]);
        assert.equal(next.draftMode, want);
      });
    }

    it('leaves the mode of new sessions alone when a live session changes mode', () => {
      const next = run([
        { type: 'info/loaded', info, preferredMode: 'plan', preferredHarness: null },
        { type: 'stream/sessions', sessions: [summary({ permissionMode: 'bypassPermissions' })] },
      ]);
      assert.equal(next.draftMode, 'plan');
    });

    it('keeps the chosen mode when the info is refreshed', () => {
      const chosen = run([
        { type: 'info/loaded', info, preferredMode: null, preferredHarness: null },
        { type: 'mode/changed', value: 'default' },
        { type: 'info/refreshed', info: { ...info, projects: ['/work/new'] } },
      ]);
      assert.deepEqual([chosen.draftMode, chosen.info?.projects], ['default', ['/work/new']]);
    });
  });

  describe('harness preference', () => {
    const twoHarnesses = { ...info, harnesses: [CLAUDE_HARNESS, PI_HARNESS] };
    /** @type {Record<string, [import('../../src/protocol.js').ServerInfo, string|null, string|null]>} */
    const cases = {
      'no preference uses the first harness': [twoHarnesses, null, 'claude'],
      'a remembered harness wins': [twoHarnesses, 'pi', 'pi'],
      'a harness the server does not offer falls back': [info, 'pi', 'claude'],
      'a server without harnesses leaves it unset': [{ ...info, harnesses: [] }, 'pi', null],
    };
    for (const [name, [offered, preferred, want]] of Object.entries(cases)) {
      it(name, () => {
        const next = run([
          { type: 'info/loaded', info: offered, preferredMode: null, preferredHarness: preferred },
        ]);
        assert.equal(next.draftHarness, want);
      });
    }

    it('takes the harness picked for the next sessions', () => {
      const next = run([
        { type: 'info/loaded', info: twoHarnesses, preferredMode: null, preferredHarness: null },
        { type: 'harness/changed', value: 'pi' },
      ]);
      assert.equal(next.draftHarness, 'pi');
    });

    /** @type {Record<string, [import('../../src/protocol.js').ServerInfo, string|null]>} */
    const refreshed = {
      'keeps a harness still offered': [twoHarnesses, 'pi'],
      'falls back when the harness is gone': [info, 'claude'],
      'leaves it unset without harnesses': [{ ...info, harnesses: [] }, null],
    };
    for (const [name, [offered, want]] of Object.entries(refreshed)) {
      it(`a refreshed info ${name}`, () => {
        const next = run([
          { type: 'info/loaded', info: twoHarnesses, preferredMode: null, preferredHarness: 'pi' },
          { type: 'info/refreshed', info: offered },
        ]);
        assert.deepEqual([next.draftHarness, next.info], [want, offered]);
      });
    }
  });

  describe('directories', () => {
    it('remembers the last used directory', () => {
      const next = run([
        { type: 'cwd/changed', value: '/work/b' },
        { type: 'ui/open', name: 'picker', open: true },
      ]);
      assert.deepEqual([next.lastCwd, next.ui.pickerOpen], ['/work/b', true]);
    });

    it('restores the server name for the login screen', () => {
      assert.equal(run([{ type: 'name/restored', value: 'devbox' }]).lastName, 'devbox');
    });
  });

  describe('background tasks', () => {
    const first = task();
    const second = task({ taskId: 't2', kind: 'subagent', description: 'review' });
    /** @param {import('../../src/protocol.js').BackgroundTask[]} tasks */
    const snapshot = (tasks) =>
      /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
        type: 'stream/tasks',
        sessionId: 's1',
        tasks,
      });

    it('starts tasks with a snapshot', () => {
      assert.deepEqual(run([snapshot([first, second])]).tasks, { s1: [first, second] });
    });

    it('updates progress by replacing the snapshot', () => {
      const progressed = { ...first, lastProgress: '3 of 9' };
      const next = run([snapshot([first]), snapshot([progressed])]);
      assert.deepEqual(next.tasks.s1, [progressed]);
    });

    it('ends a task when it leaves the snapshot', () => {
      assert.deepEqual(run([snapshot([first, second]), snapshot([second])]).tasks.s1, [second]);
    });

    it('forgets the session once the last task ended', () => {
      assert.deepEqual(run([snapshot([first]), snapshot([])]).tasks, {});
    });

    it('keeps the state when the snapshot did not change', () => {
      const before = run([snapshot([first])]);
      assert.equal(run([snapshot([{ ...first }])], before), before);
      assert.equal(run([snapshot([])]), initialState);
    });

    it('keeps sessions apart', () => {
      const next = run([
        snapshot([first]),
        { type: 'stream/tasks', sessionId: 's2', tasks: [second] },
      ]);
      assert.deepEqual(next.tasks, { s1: [first], s2: [second] });
    });

    it('clears a session on reset, replay then restores it', () => {
      const reset = run([
        snapshot([first]),
        {
          type: 'stream/reset',
          sessionId: 's1',
          data: { sessionId: 's1', logId: 'l', trimmed: false },
        },
      ]);
      assert.deepEqual(reset.tasks, {});
      assert.deepEqual(run([snapshot([first])], reset).tasks.s1, [first]);
    });

    it('clears a session when it is gone', () => {
      assert.deepEqual(
        run([snapshot([first]), { type: 'stream/gone', sessionId: 's1' }]).tasks,
        {},
      );
    });

    it('clears everything when the server restarted', () => {
      const next = run([
        { type: 'stream/hello', bootId: 'a', protocol: 1, version: '0.1.0' },
        snapshot([first]),
        { type: 'stream/hello', bootId: 'b', protocol: 1, version: '0.1.0' },
      ]);
      assert.deepEqual(next.tasks, {});
    });

    it('closes the popover when the tasks end or the route changes', () => {
      const open = run([snapshot([first]), { type: 'ui/popover', value: 'tasks' }]);
      assert.equal(open.ui.popover, 'tasks');
      assert.equal(run([snapshot([first, second])], open).ui.popover, 'tasks');
      assert.equal(run([snapshot([])], open).ui.popover, null);
      const other = run([snapshot([first]), { type: 'ui/popover', value: 'mcp' }]);
      assert.equal(run([snapshot([])], other).ui.popover, 'mcp');
      assert.equal(
        run([{ type: 'route/changed', value: { view: 'home' } }], open).ui.popover,
        null,
      );
    });
  });

  describe('mcp servers', () => {
    /**
     * @param {string} name
     * @param {import('../../src/protocol.js').McpServerView['status']} status
     * @param {Partial<import('../../src/protocol.js').McpServerView>} [extra]
     * @returns {import('../../src/protocol.js').McpServerView}
     */
    const server = (name, status, extra = {}) => ({ name, status, toolCount: 1, ...extra });
    /** @param {import('../../src/protocol.js').McpServerView[]} servers */
    const frame = (servers) =>
      /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
        type: 'stream/mcp',
        sessionId: 's1',
        servers,
      });
    const notices = (/** @type {ReturnType<typeof run>} */ state) =>
      Object.values(state.live.s1?.items ?? {})
        .filter((item) => item.kind === 'notice')
        .map((item) => /** @type {any} */ (item).text);

    it('keeps the servers of a session', () => {
      const servers = [server('db', 'connected')];
      assert.deepEqual(run([frame(servers)]).mcp, { s1: servers });
    });

    it('writes no notice into the transcript, the MCP indicator shows the status', () => {
      const next = run([
        frame([server('db', 'connected'), server('crm', 'connected')]),
        frame([server('db', 'failed', { error: 'refused' }), server('crm', 'needs-auth')]),
      ]);
      assert.deepEqual(notices(next), []);
      assert.equal(next.live.s1, undefined);
    });

    it('keeps the same state for servers that did not change', () => {
      const before = run([frame([server('db', 'connected')])]);
      assert.equal(run([frame([server('db', 'connected')])], before), before);
    });

    it('forgets the servers of a session that is gone or restarted', () => {
      const servers = [server('db', 'connected')];
      assert.deepEqual(run([frame(servers), { type: 'stream/gone', sessionId: 's1' }]).mcp, {});
      const restarted = run([
        { type: 'stream/hello', bootId: 'a', protocol: 2, version: '1' },
        frame(servers),
        { type: 'stream/hello', bootId: 'b', protocol: 2, version: '1' },
      ]);
      assert.deepEqual(restarted.mcp, {});
    });

    it('closes the panel when the route changes', () => {
      const next = run([
        { type: 'ui/popover', value: 'mcp' },
        { type: 'route/changed', value: { view: 'home' } },
      ]);
      assert.equal(next.ui.popover, null);
    });

    it('opens and closes the terminal popover, and closes it when the route changes', () => {
      const opened = run([{ type: 'ui/popover', value: 'terminal' }]);
      assert.equal(opened.ui.popover, 'terminal');
      assert.equal(run([{ type: 'ui/popover', value: null }], opened).ui.popover, null);
      const moved = run([{ type: 'route/changed', value: { view: 'home' } }], opened);
      assert.equal(moved.ui.popover, null);
    });

    it('keeps a rename across the route to its own session only', () => {
      const asked = run([{ type: 'ui/rename', sessionId: 's1' }]);
      const cases = {
        'its session': { route: { view: 'session', id: 's1' }, renameId: 's1' },
        'another session': { route: { view: 'session', id: 's2' }, renameId: null },
        'the home view': { route: { view: 'home' }, renameId: null },
      };
      for (const [name, { route, renameId }] of Object.entries(cases)) {
        const moved = run([{ type: 'route/changed', value: /** @type {any} */ (route) }], asked);
        assert.equal(moved.ui.renameId, renameId, name);
      }
      assert.equal(run([{ type: 'ui/rename', sessionId: null }], asked).ui.renameId, null);
    });

    it('opens the compact popover and closes it when the route changes', () => {
      const opened = run([{ type: 'ui/popover', value: 'compact' }]);
      assert.equal(opened.ui.popover, 'compact');
      const moved = run([{ type: 'route/changed', value: { view: 'home' } }], opened);
      assert.equal(moved.ui.popover, null);
    });

    it('opening a popover closes the one that was open', () => {
      const next = run([
        { type: 'ui/popover', value: 'terminal' },
        { type: 'ui/popover', value: 'compact' },
      ]);
      assert.equal(next.ui.popover, 'compact');
    });
  });

  describe('skills', () => {
    it('keeps the skills of a live session until it goes', () => {
      const skills = [{ name: 'review', description: '', argumentHint: '' }];
      const live = run([
        { type: 'stream/sessions', sessions: [summary()] },
        { type: 'skills/loaded', sessionId: 's1', skills },
      ]);
      assert.deepEqual(live.skills, { s1: skills });
      assert.deepEqual(run([{ type: 'skills/loaded', sessionId: 'other', skills }], live).skills, {
        s1: skills,
      });
      assert.deepEqual(run([{ type: 'stream/gone', sessionId: 's1' }], live).skills, {});
      assert.deepEqual(run([{ type: 'stream/sessions', sessions: [] }], live).skills, {});
    });
  });

  describe('models', () => {
    /** @type {import('../../src/protocol.js').ModelOption[]} */
    const models = [
      {
        value: 'sonnet',
        resolved: 'claude-sonnet-5-5',
        name: 'Sonnet',
        description: '',
        efforts: [],
      },
    ];
    /** @param {import('../../src/protocol.js').ModelOption[]} list */
    const frame = (list) =>
      /** @type {import('../../src/web/js/lib/state.js').Action} */ ({
        type: 'stream/models',
        sessionId: 's1',
        models: list,
      });

    it('keeps the list of a session and drops an empty one', () => {
      assert.deepEqual(run([frame(models)]).models, { s1: models });
      assert.deepEqual(run([frame(models), frame([])]).models, {});
    });

    it('keeps the same state for a list that did not change', () => {
      const before = run([frame(models)]);
      assert.equal(run([frame(structuredClone(models))], before), before);
    });

    it('forgets the list of a session that is gone or restarted', () => {
      assert.deepEqual(run([frame(models), { type: 'stream/gone', sessionId: 's1' }]).models, {});
      const restarted = run([
        { type: 'stream/hello', bootId: 'a', protocol: 2, version: '1' },
        frame(models),
        { type: 'stream/hello', bootId: 'b', protocol: 2, version: '1' },
      ]);
      assert.deepEqual(restarted.models, {});
      assert.deepEqual(run([frame(models), { type: 'stream/sessions', sessions: [] }]).models, {});
    });
  });

  describe('activity trace', () => {
    /**
     * @param {number} seq
     * @returns {import('../../src/protocol.js').TraceEntry}
     */
    const entry = (seq) => ({ seq, ts: seq, kind: 'sdk', title: `t${seq}`, detail: null });
    /**
     * @param {string} sessionId
     * @param {number[]} seqs
     * @returns {import('../../src/web/js/lib/state.js').Action}
     */
    const traced = (sessionId, seqs) => ({
      type: 'stream/trace',
      sessionId,
      entries: seqs.map(entry),
    });

    /** @type {import('../../src/web/js/lib/state.js').Action} */
    const loaded = { type: 'info/loaded', info, preferredMode: null, preferredHarness: null };

    it('appends entries of the followed session', () => {
      const next = run([loaded, traced('s1', [1, 2]), traced('s1', [3])]);
      assert.equal(next.trace.sessionId, 's1');
      assert.deepEqual(
        next.trace.entries.map((item) => item.seq),
        [1, 2, 3],
      );
    });

    it('starts over for another session', () => {
      const next = run([loaded, traced('s1', [1, 2]), traced('s2', [1])]);
      assert.deepEqual([next.trace.sessionId, next.trace.entries.length], ['s2', 1]);
    });

    it('empties on every new connection, then takes the replayed ring', () => {
      const next = run([
        loaded,
        traced('s1', [1, 2, 3]),
        { type: 'stream/hello', bootId: 'a', protocol: 1, version: '0.1.0' },
        traced('s1', [1, 2, 3]),
      ]);
      assert.equal(next.trace.entries.length, 3);
      const hello = run([
        loaded,
        traced('s1', [1]),
        { type: 'stream/hello', bootId: 'a', protocol: 1, version: '0.1.0' },
      ]);
      assert.deepEqual(hello.trace, { sessionId: null, entries: [] });
    });

    it('forgets the trace of a session that is gone, and only that one', () => {
      const before = run([loaded, traced('s1', [1])]);
      assert.deepEqual(run([{ type: 'stream/gone', sessionId: 's1' }], before).trace.entries, []);
      assert.equal(run([{ type: 'stream/gone', sessionId: 's2' }], before).trace, before.trace);
    });

    it('keeps as many entries as the server announced', () => {
      const small = { ...info, limits: { ...info.limits, traceMaxEntries: 3 } };
      const next = run([
        { type: 'info/loaded', info: small, preferredMode: null, preferredHarness: null },
        traced('s1', [1, 2, 3, 4, 5]),
      ]);
      assert.deepEqual(
        next.trace.entries.map((item) => item.seq),
        [3, 4, 5],
      );
    });

    it('ignores trace entries that arrive before the server info', () => {
      assert.equal(run([traced('s1', [1])]).trace, initialState.trace);
    });

    it('opens and closes the panel', () => {
      assert.equal(run([{ type: 'ui/open', name: 'activity', open: true }]).ui.activityOpen, true);
    });
  });

  it('keeps drafts per key and restores without clobbering newer text', () => {
    const typed = run([{ type: 'draft/changed', key: 'new', text: 'typed' }]);
    const restored = run([{ type: 'draft/restored', drafts: { new: 'old', s1: 'saved' } }], typed);
    assert.deepEqual(restored.drafts, { new: 'typed', s1: 'saved' });
  });

  it('collects attention ids without duplicates and clears them', () => {
    const added = run([
      { type: 'attention/added', ids: ['a', 'b'] },
      { type: 'attention/added', ids: ['b', 'c'] },
    ]);
    assert.deepEqual(added.attention, ['a', 'b', 'c']);
    const cleared = run([{ type: 'attention/cleared', sessionId: 'b' }], added);
    assert.deepEqual(cleared.attention, ['a', 'c']);
    assert.equal(run([{ type: 'attention/cleared', sessionId: 'zzz' }], cleared), cleared);
  });

  it('stores history results while loading, errors included', () => {
    const next = run([
      { type: 'history/loading', sessionId: 'h' },
      { type: 'history/loaded', sessionId: 'h', value: { error: 'Session not found' } },
    ]);
    assert.deepEqual(next.history.h, { error: 'Session not found' });
  });

  it('marks history as loading', () => {
    const next = run([{ type: 'history/loading', sessionId: 'h' }]);
    assert.deepEqual(next.history.h, { loading: true });
  });

  it('ignores a history result that arrives after invalidation', () => {
    const next = run([
      { type: 'history/loading', sessionId: 'h' },
      { type: 'history/invalidated', sessionId: 'h' },
      { type: 'history/loaded', sessionId: 'h', value: { error: 'late' } },
    ]);
    assert.equal(next.history.h, undefined);
  });

  it('drops cached history when the session goes live then gone', () => {
    const next = run([
      { type: 'history/loading', sessionId: 's1' },
      { type: 'history/loaded', sessionId: 's1', value: { error: 'x' } },
      { type: 'stream/gone', sessionId: 's1' },
    ]);
    assert.equal(next.history.s1, undefined);
  });

  it('applies a batch of events in one action', () => {
    const next = run([
      {
        type: 'stream/events',
        sessionId: 's1',
        entries: [
          { event: event('notice', { level: 'info', text: 'a' }, 1), frameId: 'x-1' },
          { event: event('notice', { level: 'info', text: 'b' }, 2), frameId: 'x-2' },
        ],
      },
    ]);
    assert.equal(next.live.s1.order.length, 2);
    assert.equal(next.lastEventIds.s1, 'x-2');
  });

  it('opens and closes the switcher', () => {
    const open = run([{ type: 'ui/open', name: 'switcher', open: true }]);
    assert.equal(open.ui.switcherOpen, true);
    assert.equal(
      run([{ type: 'ui/open', name: 'switcher', open: false }], open).ui.switcherOpen,
      false,
    );
  });

  it('counts the wake calls so a call in a row is a new one, and clears them', () => {
    const first = run([{ type: 'ui/wake', reply: 'Right away, sir.' }]);
    assert.deepEqual(first.ui.wake, { reply: 'Right away, sir.', count: 1 });
    const second = run([{ type: 'ui/wake', reply: 'As you wish.' }], first);
    assert.deepEqual(second.ui.wake, { reply: 'As you wish.', count: 2 });
    assert.equal(run([{ type: 'ui/wake', reply: null }], second).ui.wake, null);
  });

  it('handles ui and notify actions', () => {
    const next = run([
      { type: 'ui/open', name: 'help', open: true },
      { type: 'ui/toast', message: 'hi' },
      { type: 'notify/changed', value: 'on' },
      { type: 'mode/changed', value: 'plan' },
      { type: 'theme/changed', value: 'jarvis' },
    ]);
    assert.deepEqual(
      [next.ui.helpOpen, next.ui.toast, next.notify, next.draftMode, next.theme],
      [true, 'hi', 'on', 'plan', 'jarvis'],
    );
  });

  it('keeps the sidebar width within its limits', () => {
    assert.equal(initialState.sidebarWidth, 272);
    assert.equal(run([{ type: 'sidebar/resized', value: 320 }]).sidebarWidth, 320);
    assert.equal(run([{ type: 'sidebar/resized', value: 900 }]).sidebarWidth, 480);
  });

  it('keeps the same state when the width asked for does not change it', () => {
    const before = run([{ type: 'sidebar/resized', value: 480 }]);
    assert.equal(run([{ type: 'sidebar/resized', value: 900 }], before), before);
  });

  it('unfolds a project when one of its sessions starts waiting for a decision', () => {
    const next = run([
      { type: 'folded/changed', value: ['/w/a', '/w/b'] },
      { type: 'stream/sessions', sessions: [summary({ id: 's1', cwd: '/w/a' })] },
      {
        type: 'stream/sessions',
        sessions: [summary({ id: 's1', cwd: '/w/a', status: 'awaiting' })],
      },
    ]);
    assert.deepEqual(next.folded, ['/w/b']);
  });

  it('returns the same state for unknown actions', () => {
    assert.equal(reducer(initialState, /** @type {any} */ ({ type: 'nope' })), initialState);
  });
});

describe('createStore', () => {
  it('notifies subscribers only on change and supports unsubscribe', () => {
    const store = createStore(
      (/** @type {number} */ state, /** @type {number} */ delta) => state + delta,
      0,
    );
    /** @type {number[]} */
    const seen = [];
    const off = store.subscribe((state) => seen.push(state));
    store.dispatch(0);
    store.dispatch(2);
    off();
    store.dispatch(3);
    assert.deepEqual(seen, [2]);
    assert.equal(store.getState(), 5);
  });
});
