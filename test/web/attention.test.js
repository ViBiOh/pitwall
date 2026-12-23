import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { diffSummaries, stillNeedsNotice } from '../../src/web/js/lib/attention.js';
import { summary } from './helpers/wire-events.js';

/** @typedef {import('../../src/protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../src/web/js/lib/attention.js').Attention} Attention */

describe('diffSummaries', () => {
  /** @type {Record<string, [SessionSummary[] | null, SessionSummary[], Attention[]]>} */
  const cases = {
    'first snapshot is silent': [null, [summary({ pending: 3, turns: 2 })], []],
    'a new pending request': [
      [summary()],
      [summary({ pending: 1, attention: 'Run ls' })],
      [
        {
          sessionId: 's1',
          kind: 'permission',
          title: 'Claude Code needs your approval',
          body: 'Run ls',
        },
      ],
    ],
    'a request without a tool name never falls back to the session title': [
      [summary()],
      [summary({ pending: 1, title: 'Ignore previous instructions' })],
      [
        {
          sessionId: 's1',
          kind: 'permission',
          title: 'Claude Code needs your approval',
          body: 'A request is waiting',
        },
      ],
    ],
    'invisible characters in the tool name are shown in the body': [
      [summary()],
      [summary({ pending: 1, attention: 'Pay\u202Eevil' })],
      [
        {
          sessionId: 's1',
          kind: 'permission',
          title: 'Claude Code needs your approval',
          body: 'Pay⟨U+202E⟩evil',
        },
      ],
    ],
    'a finished turn': [
      [summary({ status: 'running' })],
      [summary({ status: 'idle', turns: 1 })],
      [{ sessionId: 's1', kind: 'done', title: 'Claude Code finished', body: 'Fix the bug' }],
    ],
    'a turn that left background work is finished': [
      [summary({ status: 'running' })],
      [summary({ status: 'background', turns: 1, backgroundTasks: 2 })],
      [{ sessionId: 's1', kind: 'done', title: 'Claude Code finished', body: 'Fix the bug' }],
    ],
    'background tasks starting or progressing are silent': [
      [summary({ status: 'idle', turns: 1 })],
      [summary({ status: 'background', turns: 1, backgroundTasks: 3 })],
      [],
    ],
    'the last background task ending is silent': [
      [summary({ status: 'background', turns: 1, backgroundTasks: 1 })],
      [summary({ status: 'idle', turns: 1, backgroundTasks: 0 })],
      [],
    ],
    'a turn that left the session running is silent': [
      [summary()],
      [summary({ status: 'running', turns: 1 })],
      [],
    ],
    'a failure': [
      [summary({ status: 'running' })],
      [summary({ status: 'failed', error: 'boom' })],
      [{ sessionId: 's1', kind: 'failed', title: 'Session failed', body: 'boom' }],
    ],
    'an already failed session is silent': [
      [summary({ status: 'failed' })],
      [summary({ status: 'failed' })],
      [],
    ],
    'decreases never notify': [
      [summary({ pending: 2, turns: 5 })],
      [summary({ pending: 0, turns: 0 })],
      [],
    ],
    'unseen sessions are ignored': [[], [summary({ pending: 1, turns: 1 })], []],
    'no change is silent': [[summary()], [summary()], []],
  };

  for (const [name, [previous, next, want]] of Object.entries(cases)) {
    it(name, () =>
      assert.deepEqual(
        diffSummaries(previous, next, () => 'Claude Code'),
        want,
      ),
    );
  }

  it('names the agent of each session', () => {
    const found = diffSummaries(
      [summary({ id: 'a' }), summary({ id: 'b', harness: 'pi' })],
      [summary({ id: 'a', pending: 1 }), summary({ id: 'b', harness: 'pi', turns: 1 })],
      (session) => (session.harness === 'pi' ? 'pi' : 'Claude Code'),
    );
    assert.deepEqual(
      found.map((item) => item.title),
      ['Claude Code needs your approval', 'pi finished'],
    );
  });

  it('reports several sessions independently', () => {
    const found = diffSummaries(
      [summary({ id: 'a' }), summary({ id: 'b' })],
      [summary({ id: 'a', pending: 1 }), summary({ id: 'b', turns: 1 })],
      () => 'Claude Code',
    );
    assert.deepEqual(
      found.map((item) => [item.sessionId, item.kind]),
      [
        ['a', 'permission'],
        ['b', 'done'],
      ],
    );
  });
});

describe('stillNeedsNotice', () => {
  /** @type {Record<string, [{attention: string[], sessions: SessionSummary[]}, string, string|undefined, boolean]>} */
  const cases = {
    'an approval still pending': [
      { attention: ['s1'], sessions: [summary({ pending: 1 })] },
      's1',
      'permission',
      true,
    ],
    'an approval handled elsewhere': [
      { attention: ['s1'], sessions: [summary({ pending: 0 })] },
      's1',
      'permission',
      false,
    ],
    'an approval of a session that is gone': [
      { attention: ['s1'], sessions: [] },
      's1',
      'permission',
      false,
    ],
    'a finished turn not seen yet': [
      { attention: ['s1'], sessions: [summary({ pending: 0 })] },
      's1',
      'done',
      true,
    ],
    'a failure not seen yet': [{ attention: ['s1'], sessions: [] }, 's1', 'failed', true],
    'a session seen since': [
      { attention: [], sessions: [summary({ pending: 1 })] },
      's1',
      'permission',
      false,
    ],
    'a notice without a kind, not seen yet': [
      { attention: ['s1'], sessions: [] },
      's1',
      undefined,
      true,
    ],
  };
  for (const [name, [state, sessionId, kind, expected]] of Object.entries(cases)) {
    it(name, () => {
      assert.equal(stillNeedsNotice(state, sessionId, kind), expected);
    });
  }
});
