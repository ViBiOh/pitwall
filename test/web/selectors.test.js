import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  agentCommand,
  agentLabel,
  canFork,
  cleanupCap,
  harnessOf,
  hasModal,
  isBusy,
  isLiveId,
  isTranscript,
  knownDirectories,
  listedSessions,
  newSessionCwd,
  offersHarnesses,
  offersCompact,
  offersMcpToggle,
  offersModes,
  openCwd,
  openOverlays,
  openPast,
  openSessionId,
  openSummary,
  sendableNow,
  serverProjects,
  shownHarness,
  shownTranscript,
  terminalCommand,
} from '../../src/web/js/lib/selectors.js';
import { initialState } from '../../src/web/js/lib/state.js';
import { emptyTranscript } from '../../src/web/js/lib/transcript.js';
import { summary } from './helpers/wire-events.js';
import { LIMITS } from './helpers/limits.js';
import { serverInfo, twoHarnesses } from './helpers/server-info.js';

/** @typedef {import('../../src/web/js/lib/state.js').AppState} AppState */
/** @typedef {import('../../src/protocol.js').SessionSummary} SessionSummary */

const info = serverInfo({
  root: '/w',
  defaultCwd: '/w/default',
  favorites: [{ label: 'Tunnel', path: '/w/tunnel' }],
  projects: ['/w/recent'],
});

/**
 * @param {Partial<AppState>} [overrides]
 * @returns {AppState}
 */
const state = (overrides = {}) => ({ ...initialState, info, ...overrides });
const past = (/** @type {string} */ sessionId, /** @type {string} */ cwd, harness = 'claude') => ({
  id: sessionId,
  harness,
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

describe('sendableNow', () => {
  const sendable = (/** @type {string} */ uuid) => ({ uuid, canSendNow: true });
  const held = { uuid: 'held', canSendNow: false };
  /** @type {Record<string, [SessionSummary|undefined, string|null]>} */
  const cases = {
    'no session': [undefined, null],
    'nothing waits': [summary(), null],
    'only a held message waits': [summary({ waiting: [held] }), null],
    'the newest that can go': [
      summary({ waiting: [sendable('one'), sendable('two'), held] }),
      'two',
    ],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(sendableNow(input), want));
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

describe('openSessionId', () => {
  /** @type {Record<string, [import('../../src/web/js/lib/state.js').Route, string|null]>} */
  const cases = {
    'a session on screen': [{ view: 'session', id: 'a' }, 'a'],
    'the home view': [{ view: 'home' }, null],
  };
  for (const [name, [route, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(openSessionId(state({ route })), want));
  }
});

describe('harnesses', () => {
  const SESSION_ID = '0b7e1c2a-4d5e-4f60-8a71-92b3c4d5e6f7';
  const both = twoHarnesses();
  const onPi = summary({ id: SESSION_ID, cwd: '/w/app', harness: 'pi' });
  const onClaude = summary({ id: SESSION_ID, cwd: '/w/app' });
  /**
   * @param {import('../../src/protocol.js').SessionSummary[]} sessions
   * @param {Partial<AppState>} [overrides]
   * @returns {AppState}
   */
  const opened = (sessions, overrides = {}) =>
    state({
      info: both,
      sessions,
      route: { view: 'session', id: SESSION_ID },
      ...overrides,
    });

  /**
   * @param {string} harness
   * @returns {Partial<AppState>}
   */
  const listed = (harness) => ({
    past: {
      items: [past(SESSION_ID, '/w/app', harness)],
      hasMore: false,
      nextOffset: 1,
      loading: false,
    },
  });
  /**
   * @param {string} harness
   * @returns {Partial<AppState>}
   */
  const loaded = (harness) => ({
    history: { [SESSION_ID]: { ...emptyTranscript(SESSION_ID), harness } },
  });

  /** @type {Record<string, [AppState, import('../../src/protocol.js').SessionSummary|undefined, string|null]>} */
  const found = {
    'a live session': [opened([onPi]), onPi, 'pi'],
    'a past session of the list': [opened([], listed('pi')), undefined, 'pi'],
    'a loaded past session beyond the list': [opened([], loaded('pi')), undefined, 'pi'],
    'a past session not loaded yet': [opened([]), undefined, null],
    'a live session before the server info': [state({ info: null }), onPi, null],
  };
  for (const [name, [given, session, want]] of Object.entries(found)) {
    it(`finds the harness of ${name}`, () =>
      assert.equal(harnessOf(given, session)?.id ?? null, want));
  }

  /** @type {Record<string, [AppState, import('../../src/protocol.js').SessionSummary|undefined, string]>} */
  const labels = {
    'a pi session': [opened([onPi]), onPi, 'pi'],
    'a Claude Code session': [opened([onClaude]), onClaude, 'Claude Code'],
    'a past session': [opened([], listed('claude')), undefined, 'Claude Code'],
    'before the server info': [state({ info: null }), onPi, 'the agent'],
  };
  for (const [name, [given, session, want]] of Object.entries(labels)) {
    it(`names the agent of ${name}`, () => assert.equal(agentLabel(given, session), want));
  }

  /** @type {Record<string, [AppState, import('../../src/protocol.js').SessionSummary|undefined, [boolean, boolean]]>} */
  const capabilities = {
    'a Claude Code session': [opened([onClaude]), onClaude, [true, true]],
    'a pi session': [opened([onPi]), onPi, [false, false]],
    'a past pi session': [opened([], listed('pi')), undefined, [false, false]],
    'a past session of a harness not loaded yet': [opened([]), undefined, [true, true]],
    'a harness the server does not list': [
      opened([{ ...onPi, harness: 'other' }]),
      { ...onPi, harness: 'other' },
      [true, true],
    ],
  };
  for (const [name, [given, session, [modes, toggle]]] of Object.entries(capabilities)) {
    it(`offers modes and the MCP toggle for ${name}: ${modes}, ${toggle}`, () =>
      assert.deepEqual(
        [offersModes(given, session), offersMcpToggle(given, session)],
        [modes, toggle],
      ));
  }

  /** @type {Record<string, [AppState, import('../../src/protocol.js').SessionSummary|undefined, string|null]>} */
  const chips = {
    'a live session': [opened([onPi]), onPi, 'pi'],
    'a past session of the list': [opened([], listed('claude')), undefined, 'Claude Code'],
    'a past session not loaded yet': [opened([]), undefined, null],
    'a harness the server does not list': [
      opened([{ ...onPi, harness: 'other' }]),
      { ...onPi, harness: 'other' },
      'other',
    ],
    'a server with one harness': [state({ info: serverInfo() }), onClaude, null],
  };
  for (const [name, [given, session, want]] of Object.entries(chips)) {
    it(`shows the harness chip of ${name}`, () => assert.equal(shownHarness(given, session), want));
  }

  it('gives the program that starts the agent in a terminal', () => {
    assert.deepEqual(
      [agentCommand(opened([onPi]), onPi), agentCommand(opened([onClaude]), onClaude)],
      ['pi', 'claude'],
    );
    assert.equal(agentCommand(state({ info: null }), onPi), null);
  });

  it('tells a live session from a past one, and finds the past one on screen', () => {
    assert.deepEqual(
      [isLiveId(opened([onPi]), SESSION_ID), isLiveId(opened([]), SESSION_ID)],
      [true, false],
    );
    assert.equal(openPast(opened([], listed('pi')))?.id, SESSION_ID);
    assert.equal(openPast(opened([])), undefined);
    assert.deepEqual(
      [isTranscript(undefined), isTranscript({ error: 'x' }), isTranscript(emptyTranscript('a'))],
      [false, false, true],
    );
  });

  it('asks for a harness only when the server offers several', () => {
    assert.equal(offersHarnesses(opened([])), true);
    assert.equal(offersHarnesses(state({ info: serverInfo() })), false);
    assert.equal(offersHarnesses(state({ info: null })), false);
  });

  /** @type {Record<string, [AppState, string]>} */
  const commands = {
    'a pi session': [opened([onPi]), `cd '/w/app' && pi --session ${SESSION_ID}`],
    'a Claude Code session': [opened([onClaude]), `cd '/w/app' && claude --resume ${SESSION_ID}`],
    'a session nothing was sent to': [opened([{ ...onPi, started: false }]), ''],
  };
  for (const [name, [given, want]] of Object.entries(commands)) {
    it(`gives the terminal command of ${name}`, () => assert.equal(terminalCommand(given), want));
  }

  it('offers to compact only a session whose harness takes the command', () => {
    const context = { percentage: 95, totalTokens: 190, maxTokens: 200, autoCompact: false };
    assert.equal(offersCompact(opened([{ ...onClaude, context }])), true);
    assert.equal(offersCompact(opened([{ ...onPi, context }])), false);
  });

  /** @type {Record<string, [AppState, import('../../src/protocol.js').SessionSummary|undefined, boolean]>} */
  const forks = {
    'a live pi session': [opened([onPi]), onPi, false],
    'a live Claude Code session': [opened([onClaude]), onClaude, true],
    'a past pi session': [opened([], listed('pi')), undefined, false],
    'a past Claude Code session': [opened([], listed('claude')), undefined, true],
    'a past session not loaded yet': [opened([]), undefined, false],
  };
  for (const [name, [given, session, want]] of Object.entries(forks)) {
    it(`forks ${name} only when its harness can`, () =>
      assert.equal(canFork(given, session), want));
  }
});
