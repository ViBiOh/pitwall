import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  foldedStatus,
  groupByProject,
  knownProjects,
  projectLabels,
  projectName,
  parseFolded,
  projectOptions,
  startDirectory,
  unfoldAwaiting,
} from '../../src/web/js/lib/projects.js';
import { summary } from './helpers/wire-events.js';

/**
 * @param {string} sessionId
 * @param {string} cwd
 * @param {number} lastModified
 * @returns {import('../../src/protocol.js').PastSession}
 */
const past = (sessionId, cwd, lastModified) => ({
  id: sessionId,
  harness: 'claude',
  cwd,
  title: sessionId,
  lastModified,
  createdAt: null,
  gitBranch: null,
  recentlyActive: false,
  archived: false,
});

describe('foldedStatus', () => {
  it('counts the states of the sessions, most urgent first, and leaves read idle ones out', () => {
    const sessions = [
      summary({ id: 'r1', status: 'running' }),
      summary({ id: 'u1', status: 'idle' }),
      summary({ id: 'i1', status: 'idle' }),
      summary({ id: 'f1', status: 'failed' }),
      summary({ id: 'r2', status: 'running' }),
      summary({ id: 'b1', status: 'background' }),
      summary({ id: 'a1', status: 'awaiting' }),
    ];
    assert.deepEqual(foldedStatus(sessions, ['u1', 'r1']), [
      { kind: 'awaiting', count: 1 },
      { kind: 'failed', count: 1 },
      { kind: 'running', count: 2 },
      { kind: 'background', count: 1 },
      { kind: 'unread', count: 1 },
    ]);
  });

  it('is empty when nothing needs a look', () => {
    assert.deepEqual(foldedStatus([summary({ id: 'i1', status: 'idle' })], []), []);
  });
});

describe('parseFolded', () => {
  /** @type {Record<string, [string|null, string[]]>} */
  const cases = {
    'nothing stored': [null, []],
    'a list of directories': ['["/w/a","/w/b"]', ['/w/a', '/w/b']],
    'entries that are not directories': ['["/w/a",3,null]', ['/w/a']],
    'not a list': ['{"a":1}', []],
    'not JSON': ['/w/a', []],
  };
  for (const [name, [raw, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(parseFolded(raw), want));
  }
});

describe('unfoldAwaiting', () => {
  const folded = ['/w/a', '/w/b'];
  /** @type {Record<string, {before: import('../../src/protocol.js').SessionSummary[], after: import('../../src/protocol.js').SessionSummary[], want: string[]}>} */
  const cases = {
    'a session that starts waiting unfolds its project': {
      before: [summary({ id: 's1', cwd: '/w/a', status: 'running' })],
      after: [summary({ id: 's1', cwd: '/w/a', status: 'awaiting' })],
      want: ['/w/b'],
    },
    'a session that was already waiting leaves its project folded': {
      before: [summary({ id: 's1', cwd: '/w/a', status: 'awaiting' })],
      after: [summary({ id: 's1', cwd: '/w/a', status: 'awaiting' })],
      want: folded,
    },
    'a new session that waits unfolds its project': {
      before: [],
      after: [summary({ id: 's1', cwd: '/w/b', status: 'awaiting' })],
      want: ['/w/a'],
    },
    'other states leave every project folded': {
      before: [summary({ id: 's1', cwd: '/w/a', status: 'idle' })],
      after: [summary({ id: 's1', cwd: '/w/a', status: 'failed' })],
      want: folded,
    },
  };
  for (const [name, { before, after, want }] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(unfoldAwaiting(folded, before, after), want));
  }

  it('gives back the same list when nothing unfolds', () => {
    assert.equal(unfoldAwaiting(folded, [], []), folded);
  });
});

describe('projectName', () => {
  const cases = new Map([
    ['/home/dev/code/app', 'app'],
    ['/home/dev/code/app/', 'app'],
    ['/app', 'app'],
    ['/', '/'],
    ['', '/'],
  ]);
  for (const [input, want] of cases) {
    it(JSON.stringify(input), () => assert.equal(projectName(input), want));
  }
});

describe('projectLabels', () => {
  /** @type {Record<string, [string[], Record<string, string>]>} */
  const cases = {
    'distinct basenames stay short': [['/w/app', '/w/api'], { '/w/app': 'app', '/w/api': 'api' }],
    'a clash takes the parent directory': [
      ['/a/app', '/b/app', '/w/api'],
      { '/a/app': 'a/app', '/b/app': 'b/app', '/w/api': 'api' },
    ],
    'a deeper clash keeps widening': [
      ['/x/work/app', '/y/work/app'],
      { '/x/work/app': 'x/work/app', '/y/work/app': 'y/work/app' },
    ],
    'a path that cannot widen stays short': [
      ['/app', '/x/app'],
      { '/app': 'app', '/x/app': 'x/app' },
    ],
    'duplicates collapse': [['/w/app', '/w/app'], { '/w/app': 'app' }],
    'the root is named': [['/'], { '/': '/' }],
    nothing: [[], {}],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(Object.fromEntries(projectLabels(input)), want));
  }
});

describe('knownProjects', () => {
  it('lists live sessions by activity, then server projects, then past ones, once each', () => {
    const sessions = [
      summary({ id: 'old', cwd: '/w/a', lastActivityAt: 1 }),
      summary({ id: 'new', cwd: '/w/b', lastActivityAt: 9 }),
      summary({ id: 'dup', cwd: '/w/a', lastActivityAt: 5 }),
    ];
    const items = [past('p1', '/w/d', 1), past('p2', '/w/c', 1)];
    assert.deepEqual(knownProjects({ sessions, past: items, known: ['/w/c', '/w/e'] }), [
      '/w/b',
      '/w/a',
      '/w/c',
      '/w/e',
      '/w/d',
    ]);
  });
});

describe('projectOptions', () => {
  it('sorts by label and disambiguates clashes', () => {
    const options = projectOptions({
      sessions: [summary({ cwd: '/b/app' })],
      past: [past('p', '/a/app', 1)],
      known: ['/w/zed'],
    });
    assert.deepEqual(options, [
      { cwd: '/a/app', label: 'a/app' },
      { cwd: '/b/app', label: 'b/app' },
      { cwd: '/w/zed', label: 'zed' },
    ]);
  });
});

describe('groupByProject', () => {
  const sessions = [
    summary({ id: 'l1', cwd: '/w/a', lastActivityAt: 50 }),
    summary({ id: 'l2', cwd: '/w/b', lastActivityAt: 10 }),
  ];
  const items = [past('p1', '/w/b', 90), past('p2', '/w/c', 20), past('p3', '/w/a', 5)];

  /**
   * @param {string|null} filter
   * @param {typeof sessions} [live]
   */
  const summarize = (filter, live = sessions) =>
    groupByProject({ sessions: live, past: items, known: [], filter }).map((group) => [
      group.label,
      group.live.map((session) => session.id),
      group.past.map((item) => item.id),
    ]);

  it('groups live and past sessions and orders groups by latest activity', () => {
    assert.deepEqual(summarize(null), [
      ['b', ['l2'], ['p1']],
      ['a', ['l1'], ['p3']],
      ['c', [], ['p2']],
    ]);
  });

  it('orders the live sessions of a project by the end of their last turn', () => {
    const live = [
      summary({ id: 'early', cwd: '/w/a', lastTurnEndAt: 3 }),
      summary({ id: 'done', cwd: '/w/a', lastTurnEndAt: 8 }),
      summary({ id: 'mid', cwd: '/w/a', lastTurnEndAt: 5 }),
    ];
    assert.deepEqual(summarize('/w/a', live), [['a', ['done', 'mid', 'early'], ['p3']]]);
  });

  it('shows one project', () => {
    assert.deepEqual(summarize('/w/c'), [['c', [], ['p2']]]);
  });

  it('shows nothing for a project without sessions', () => {
    assert.deepEqual(summarize('/w/none'), []);
  });

  it('keeps labels stable whatever the filter', () => {
    const clash = [summary({ id: 'x', cwd: '/z/a', lastActivityAt: 1 })];
    assert.deepEqual(
      summarize('/w/a', clash).map(([label]) => label),
      ['w/a'],
    );
  });

  it('breaks activity ties by label', () => {
    const tied = [
      summary({ id: 'z', cwd: '/w/zed', lastActivityAt: 7 }),
      summary({ id: 'y', cwd: '/w/yak', lastActivityAt: 7 }),
    ];
    const groups = groupByProject({ sessions: tied, past: [], known: [], filter: null });
    assert.deepEqual(
      groups.map((group) => group.label),
      ['yak', 'zed'],
    );
  });
});

describe('startDirectory', () => {
  const fallback = '/w/default';
  const known = ['/w/known'];

  /** @type {Record<string, [string|null, string|null, string]>} */
  const cases = {
    'the open session wins': ['/w/open', '/w/known', '/w/open'],
    'then the last used directory': [null, '/w/known', '/w/known'],
    'the last used directory may be the default': [null, fallback, fallback],
    'an unknown last directory falls back': [null, '/w/gone', fallback],
    'nothing remembered': [null, null, fallback],
  };
  for (const [name, [current, last, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(startDirectory({ current, last, fallback, known }), want));
  }
});
