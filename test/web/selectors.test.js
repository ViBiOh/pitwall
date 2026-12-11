import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  cleanupCap,
  hasModal,
  isBusy,
  knownDirectories,
  needsNewStream,
  newSessionCwd,
  openCwd,
  openOverlays,
  openSummary,
  pastListKey,
  serverProjects,
  shownTranscript,
} from '../../src/web/js/lib/selectors.js';
import { initialState } from '../../src/web/js/lib/store.js';
import { emptyTranscript } from '../../src/web/js/lib/transcript.js';
import { summary } from './helpers/events.js';
import { LIMITS } from './helpers/limits.js';

/** @typedef {import('../../src/web/js/lib/store.js').AppState} AppState */

/** @type {import('../../src/protocol.js').ServerInfo} */
const info = {
  version: '1',
  host: 'devbox',
  name: 'devbox',
  remote: null,
  platform: 'linux',
  root: '/w',
  defaultCwd: '/w/default',
  favorites: [{ label: 'Tunnel', path: '/w/tunnel' }],
  projects: ['/w/recent'],
  permissionModes: ['default'],
  defaultPermissionMode: 'default',
  defaultEffort: 'medium',
  limits: LIMITS,
  themes: [],
};

/**
 * @param {Partial<AppState>} [overrides]
 * @returns {AppState}
 */
const state = (overrides = {}) => ({ ...initialState, info, ...overrides });
const past = (/** @type {string} */ sessionId, /** @type {string} */ cwd) => ({
  id: sessionId,
  cwd,
  title: sessionId,
  lastModified: 1,
  createdAt: null,
  gitBranch: null,
  recentlyActive: false,
  archived: false,
});

describe('openCwd', () => {
  /** @type {Record<string, [Partial<AppState>, string|null]>} */
  const cases = {
    'no session on screen': [{ route: { view: 'home' } }, null],
    'the draft has no session': [{ route: { view: 'draft' } }, null],
    'a live session': [
      { route: { view: 'session', id: 'a' }, sessions: [summary({ id: 'a', cwd: '/w/live' })] },
      '/w/live',
    ],
    'a past session of the list': [
      {
        route: { view: 'session', id: 'a' },
        past: { items: [past('a', '/w/past')], hasMore: false, nextOffset: 1, loading: false },
      },
      '/w/past',
    ],
    'a loaded transcript beyond the list': [
      {
        route: { view: 'session', id: 'a' },
        history: { a: { ...emptyTranscript('a'), cwd: '/w/history' } },
      },
      '/w/history',
    ],
    'a session that is still loading': [
      { route: { view: 'session', id: 'a' }, history: { a: { loading: true } } },
      null,
    ],
    'live wins over past': [
      {
        route: { view: 'session', id: 'a' },
        sessions: [summary({ id: 'a', cwd: '/w/live' })],
        past: { items: [past('a', '/w/past')], hasMore: false, nextOffset: 1, loading: false },
      },
      '/w/live',
    ],
  };
  for (const [name, [overrides, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(openCwd(state(overrides)), want));
  }
});

describe('needsNewStream', () => {
  /** @typedef {Parameters<typeof needsNewStream>} StreamArgs */
  /** @type {StreamArgs[0]} */
  const steady = { open: true, sessionId: 'a', trace: false, gone: false };
  /** @type {StreamArgs[1]} */
  const same = { sessionId: 'a', trace: false };
  /** @type {Record<string, [StreamArgs[0], StreamArgs[1], string[], boolean]>} */
  const cases = {
    'nothing changed': [steady, same, ['a'], false],
    'no stream yet': [{ ...steady, open: false }, same, [], true],
    'another session on screen': [steady, { ...same, sessionId: 'b' }, ['a', 'b'], true],
    'trace toggled': [steady, { ...same, trace: true }, ['a'], true],
    'gone and still gone': [{ ...steady, gone: true }, same, [], false],
    'gone, then resumed': [{ ...steady, gone: true }, same, ['a'], true],
    'home view after a gone session': [
      { ...steady, sessionId: null, gone: true },
      { sessionId: null, trace: false },
      ['a'],
      false,
    ],
  };
  for (const [name, [current, wanted, liveIds, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(needsNewStream(current, wanted, liveIds), want));
  }
});

describe('serverProjects', () => {
  /** @type {Record<string, [AppState, string[]]>} */
  const cases = {
    'favorites first, even with no session': [state(), ['/w/tunnel', '/w/recent']],
    'a favorite listed as recent too appears once': [
      state({ info: { ...info, projects: ['/w/tunnel', '/w/recent'] } }),
      ['/w/tunnel', '/w/recent'],
    ],
    'nothing before the server info is known': [{ ...initialState }, []],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(serverProjects(input), want));
  }
});

describe('knownDirectories', () => {
  it('lists favorites, the default, live then recent projects, once each', () => {
    const listed = knownDirectories(
      state({
        sessions: [summary({ cwd: '/w/live' }), summary({ id: 'b', cwd: '/w/tunnel' })],
        past: { items: [past('p', '/w/old')], hasMore: false, nextOffset: 1, loading: false },
      }),
    );
    assert.deepEqual(listed, ['/w/tunnel', '/w/default', '/w/live', '/w/recent', '/w/old']);
  });

  it('works before the server info is known', () => {
    assert.deepEqual(knownDirectories({ ...initialState }), []);
  });
});

describe('newSessionCwd', () => {
  /** @type {Record<string, [Partial<AppState>, string]>} */
  const cases = {
    'an explicit choice wins': [
      { draftCwd: '/w/chosen', lastCwd: '/w/recent', route: { view: 'home' } },
      '/w/chosen',
    ],
    'the project on screen comes next': [
      {
        route: { view: 'session', id: 'a' },
        sessions: [summary({ id: 'a', cwd: '/w/live' })],
        lastCwd: '/w/recent',
      },
      '/w/live',
    ],
    'then the last used directory': [{ lastCwd: '/w/recent' }, '/w/recent'],
    'a last directory nobody lists falls back to the first favorite': [
      { lastCwd: '/w/gone' },
      '/w/tunnel',
    ],
    'nothing remembered uses the first favorite': [{}, '/w/tunnel'],
  };
  for (const [name, [overrides, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(newSessionCwd(state(overrides)), want));
  }

  it('uses the server default without favorites', () => {
    const noFavorites = state({ info: { ...info, favorites: [] } });
    assert.equal(newSessionCwd(noFavorites), '/w/default');
  });

  it('is empty before the server info is known', () => {
    assert.equal(newSessionCwd({ ...initialState }), '');
  });
});

describe('pastListKey', () => {
  const base = pastListKey([{ id: 'a' }, { id: 'b' }], 3);

  /** @type {Record<string, [Parameters<typeof pastListKey>, boolean]>} */
  const cases = {
    'nothing changed': [[[{ id: 'a' }, { id: 'b' }], 3], true],
    'another client archived or deleted a session': [[[{ id: 'a' }, { id: 'b' }], 4], false],
    'a session ended or went live': [[[{ id: 'a' }], 3], false],
    'the sessions came in another order': [[[{ id: 'b' }, { id: 'a' }], 3], false],
    'an older server sends no revision': [[[{ id: 'a' }, { id: 'b' }], undefined], false],
  };
  for (const [name, [args, same]] of Object.entries(cases)) {
    it(`${same ? 'keeps' : 'changes'} the key when ${name}`, () => {
      assert.equal(pastListKey(...args) === base, same);
    });
  }
});

describe('cleanupCap', () => {
  it('is what the server allows one cleanup to act on', () => {
    assert.equal(cleanupCap(state()), LIMITS.cleanupMaxSessions);
  });

  it('is unlimited until the server has said', () => {
    assert.equal(cleanupCap(state({ info: null })), Infinity);
  });
});

describe('openSummary', () => {
  /** @type {Record<string, [Partial<AppState>, string|undefined]>} */
  const cases = {
    home: [{ route: { view: 'home' }, sessions: [summary({ id: 'a' })] }, undefined],
    draft: [{ route: { view: 'draft' }, sessions: [summary({ id: 'a' })] }, undefined],
    'a live session': [
      { route: { view: 'session', id: 'a' }, sessions: [summary({ id: 'a' })] },
      'a',
    ],
    'a past session': [{ route: { view: 'session', id: 'a' } }, undefined],
  };
  for (const [name, [overrides, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(openSummary(state(overrides))?.id, want));
  }
});

describe('isBusy', () => {
  /** @type {Record<string, [{status: string}|undefined, boolean]>} */
  const cases = {
    'no session': [undefined, false],
    running: [{ status: 'running' }, true],
    awaiting: [{ status: 'awaiting' }, true],
    idle: [{ status: 'idle' }, false],
    background: [{ status: 'background' }, false],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(isBusy(input), want));
  }
});

describe('shownTranscript', () => {
  const live = emptyTranscript('a');
  const history = { ...emptyTranscript('a'), cwd: '/w/history' };
  /** @type {Record<string, [Partial<AppState>, string|null]>} */
  const cases = {
    'nothing loaded': [{}, null],
    'a history load in flight': [{ history: { a: { loading: true } } }, null],
    'live transcript of a live session': [
      { sessions: [summary({ id: 'a' })], live: { a: live }, history: { a: history } },
      'live',
    ],
    'live transcript before the history loads': [{ live: { a: live } }, 'live'],
    'history replaces the live transcript of an ended session': [
      { live: { a: live }, history: { a: history } },
      'history',
    ],
    'history only': [{ history: { a: history } }, 'history'],
  };
  for (const [name, [overrides, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(shownTranscript(state(overrides), 'a')?.source ?? null, want));
  }
});

describe('openOverlays', () => {
  /** @param {Partial<AppState['ui']>} fields */
  const withUi = (fields) =>
    state({
      route: { view: 'session', id: 's1' },
      sessions: [summary({ id: 's1', backgroundTasks: 1 })],
      mcp: { s1: [{ name: 'docs', status: 'connected', toolCount: 1 }] },
      ui: { ...initialState.ui, ...fields },
    });
  /** @type {Record<string, [Partial<AppState['ui']>, boolean, string[]]>} */
  const cases = {
    nothing: [{}, false, []],
    'the activity panel focused': [{}, true, ['activity']],
    'a popover': [{ popover: 'mcp' }, false, ['mcp']],
    'a popover whose panel is hidden': [{ popover: 'compact' }, false, []],
    'escape order': [
      {
        drawerOpen: true,
        popover: 'tasks',
        helpOpen: true,
        switcherOpen: true,
        pickerOpen: true,
        dialog: { kind: 'cleanup', cwd: null },
      },
      true,
      ['dialog', 'activity', 'picker', 'switcher', 'help', 'tasks', 'drawer'],
    ],
  };
  for (const [name, [fields, focused, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(openOverlays(withUi(fields), focused), want));
  }
});

describe('hasModal', () => {
  /** @type {Record<string, [import('../../src/web/js/lib/selectors.js').Overlay[], boolean]>} */
  const cases = {
    none: [[], false],
    'a dialog': [['dialog'], true],
    'the picker': [['picker'], true],
    'the switcher': [['switcher'], true],
    'the help': [['help'], true],
    'a popover': [['compact'], false],
    'the drawer': [['drawer'], false],
    'the activity panel': [['activity'], false],
  };
  for (const [name, [overlays, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(hasModal(overlays), want));
  }
});
