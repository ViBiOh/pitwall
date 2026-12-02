import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { diffSummaries } from '../../src/web/js/lib/attention.js';
import { summary } from './helpers/events.js';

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
          title: 'Claude needs your approval',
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
          title: 'Claude needs your approval',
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
          title: 'Claude needs your approval',
          body: 'Pay⟨U+202E⟩evil',
        },
      ],
    ],
    'a finished turn': [
      [summary({ status: 'running' })],
      [summary({ status: 'idle', turns: 1 })],
      [{ sessionId: 's1', kind: 'done', title: 'Claude finished', body: 'Fix the bug' }],
    ],
    'a turn that left background work is finished': [
      [summary({ status: 'running' })],
      [summary({ status: 'background', turns: 1, backgroundTasks: 2 })],
      [{ sessionId: 's1', kind: 'done', title: 'Claude finished', body: 'Fix the bug' }],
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
    it(name, () => assert.deepEqual(diffSummaries(previous, next), want));
  }

  it('reports several sessions independently', () => {
    const found = diffSummaries(
      [summary({ id: 'a' }), summary({ id: 'b' })],
      [summary({ id: 'a', pending: 1 }), summary({ id: 'b', turns: 1 })],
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
