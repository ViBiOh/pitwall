import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  cleanupCap,
  enteredUnstarted,
  goneUnstarted,
  isUnstarted,
  hasModal,
  isBusy,
  knownDirectories,
  leftUnstarted,
  listedSessions,
  needsNewStream,
  newSessionCwd,
  openCwd,
  openOverlays,
  openSummary,
  pastListKey,
  serverProjects,
  shownTranscript,
  unstartedIds,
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
  const live = (/** @type {string} */ sessionId, started = true) => ({ id: sessionId, started });
  const base = pastListKey([live('a'), live('b')], 3);

  /** @type {Record<string, [Parameters<typeof pastListKey>, boolean]>} */
  const cases = {
    'nothing changed': [[[live('a'), live('b')], 3], true],
    'another client archived or deleted a session': [[[live('a'), live('b')], 4], false],
    'a session ended or went live': [[[live('a')], 3], false],
    'the sessions came in another order': [[[live('b'), live('a')], 3], false],
    'an older server sends no revision': [[[live('a'), live('b')], undefined], false],
    'a session nothing was sent to came': [[[live('n', false), live('a'), live('b')], 3], true],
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

describe('listedSessions', () => {
  it('leaves out the sessions nothing was sent to', () => {
    const sessions = [summary({ id: 'a' }), summary({ id: 'b', started: false })];
    assert.deepEqual(
      listedSessions(state({ sessions })).map((session) => session.id),
      ['a'],
    );
  });
});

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
  /** @type {Record<string, [import('../../src/web/js/lib/store.js').Route, import('../../src/web/js/lib/store.js').Route, string|null]>} */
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
  /** @type {Record<string, [import('../../src/web/js/lib/store.js').Route, import('../../src/web/js/lib/store.js').Route, string|null]>} */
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

describe('openSummary', () => {
  /** @type {Record<string, [Partial<AppState>, string|undefined]>} */
  const cases = {
    home: [{ route: { view: 'home' }, sessions: [summary({ id: 'a' })] }, undefined],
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
