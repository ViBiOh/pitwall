import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SWITCHER_MAX_ENTRIES } from '../../src/web/js/constants.js';
import { switcherEntries } from '../../src/web/js/lib/switcher.js';
import { initialState, reducer } from '../../src/web/js/lib/store.js';
import { pastSession, summary } from './helpers/events.js';

/** @typedef {import('../../src/web/js/lib/store.js').Action} Action */

/**
 * @param {import('../../src/protocol.js').SessionSummary[]} sessions
 * @param {import('../../src/protocol.js').PastSession[]} items
 * @param {Action[]} [extra]
 */
function stateOf(sessions, items, extra = []) {
  return /** @type {Action[]} */ ([
    { type: 'stream/sessions', sessions },
    {
      type: 'past/loaded',
      cwd: null,
      archived: false,
      items,
      hasMore: false,
      nextOffset: items.length,
      append: false,
    },
    ...extra,
  ]).reduce(reducer, initialState);
}

const SESSIONS = [
  summary({ id: 'l1', cwd: '/work/app', title: 'Fix the login', lastActivityAt: 10 }),
  summary({ id: 'l2', cwd: '/work/api', title: 'Add rate limits', lastActivityAt: 20 }),
];
const PAST = [
  pastSession({ id: 'p1', cwd: '/work/app', title: 'Old login bug', lastModified: 50 }),
  pastSession({ id: 'p2', cwd: '/work/api', title: 'Write docs', lastModified: 40 }),
  pastSession({ id: 'l1', cwd: '/work/app', title: 'Fix the login', lastModified: 30 }),
];

describe('switcherEntries', () => {
  const cases = {
    'everything for an empty query, live first, newest first': {
      query: '',
      want: ['l2', 'l1', 'p1', 'p2'],
    },
    'a word of the title, in any case': { query: 'LOGIN', want: ['l1', 'p1'] },
    'a word of the project': { query: 'api', want: ['l2', 'p2'] },
    'every word, from the title or the project': { query: 'login app', want: ['l1', 'p1'] },
    'nothing when a word is missing': { query: 'login api', want: [] },
  };
  for (const [name, { query, want }] of Object.entries(cases)) {
    it(`lists ${name}`, () => {
      const entries = switcherEntries(stateOf(SESSIONS, PAST), query);
      assert.deepEqual(
        entries.map((entry) => entry.id),
        want,
      );
    });
  }

  it('leaves out a session nothing was sent to', () => {
    const sessions = [...SESSIONS, summary({ id: 'n1', cwd: '/work/app', started: false })];
    assert.deepEqual(
      switcherEntries(stateOf(sessions, PAST), '').map((entry) => entry.id),
      ['l2', 'l1', 'p1', 'p2'],
    );
  });

  it('names the project as the sidebar does and keeps the status of a live session', () => {
    const [live, , past] = switcherEntries(stateOf(SESSIONS, PAST), '');
    assert.deepEqual(
      [live.project, live.status, past.project, past.status],
      ['api', 'idle', 'app', null],
    );
  });

  it('lists the live sessions of every project while the sidebar shows one', () => {
    const state = /** @type {Action[]} */ ([
      { type: 'stream/sessions', sessions: SESSIONS },
      { type: 'filter/changed', cwd: '/work/api' },
      {
        type: 'past/loaded',
        cwd: '/work/api',
        archived: false,
        items: [PAST[1]],
        hasMore: false,
        nextOffset: 1,
        append: false,
      },
    ]).reduce(reducer, initialState);
    assert.deepEqual(
      switcherEntries(state, '').map((entry) => entry.id),
      ['l2', 'l1', 'p2'],
    );
  });

  it(`lists at most ${SWITCHER_MAX_ENTRIES} sessions`, () => {
    const many = Array.from({ length: SWITCHER_MAX_ENTRIES + 5 }, (_item, index) =>
      pastSession({ id: `p${index}`, lastModified: index }),
    );
    assert.equal(switcherEntries(stateOf([], many), '').length, SWITCHER_MAX_ENTRIES);
  });
});
