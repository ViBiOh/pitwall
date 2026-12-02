import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  appendTrace,
  clockTime,
  countKinds,
  filterTrace,
  traceLine,
} from '../../src/web/js/lib/trace.js';

/** @typedef {import('../../src/protocol.js').TraceEntry} TraceEntry */

/**
 * @param {number} seq
 * @param {Partial<TraceEntry>} [overrides]
 * @returns {TraceEntry}
 */
const entry = (seq, overrides = {}) => ({
  seq,
  ts: 0,
  kind: 'sdk',
  title: `entry ${seq}`,
  detail: null,
  ...overrides,
});
const seqs = (/** @type {TraceEntry[]} */ entries) => entries.map((item) => item.seq);

describe('appendTrace', () => {
  /** @type {Record<string, {entries: number[], incoming: number[], max: number, want: number[]}>} */
  const cases = {
    'appends in order': { entries: [1, 2], incoming: [3, 4], max: 10, want: [1, 2, 3, 4] },
    'starts from nothing': { entries: [], incoming: [1, 2], max: 10, want: [1, 2] },
    'keeps the newest entries when over the cap': {
      entries: [1, 2, 3],
      incoming: [4, 5],
      max: 4,
      want: [2, 3, 4, 5],
    },
    'caps a single large batch': { entries: [], incoming: [1, 2, 3, 4, 5], max: 2, want: [4, 5] },
    'skips entries already seen': {
      entries: [1, 2, 3],
      incoming: [2, 3, 4],
      max: 10,
      want: [1, 2, 3, 4],
    },
    'ignores a batch of seen entries': { entries: [5], incoming: [1, 5], max: 10, want: [5] },
  };
  for (const [name, { entries, incoming, max, want }] of Object.entries(cases)) {
    it(name, () => {
      const result = appendTrace(
        entries.map((seq) => entry(seq)),
        incoming.map((seq) => entry(seq)),
        max,
      );
      assert.deepEqual(seqs(result), want);
    });
  }

  it('returns the same array when nothing is new', () => {
    const entries = [entry(1)];
    assert.equal(appendTrace(entries, [entry(1)], 10), entries);
    assert.equal(appendTrace(entries, [], 10), entries);
  });
});

describe('filterTrace', () => {
  const entries = [
    entry(1, { kind: 'sdk', title: 'assistant', detail: 'Read file' }),
    entry(2, { kind: 'tool', title: 'Bash', detail: 'allowed by classifier' }),
    entry(3, { kind: 'tool', title: 'Edit', detail: 'denied by user' }),
    entry(4, { kind: 'stderr', title: 'warning: slow' }),
    entry(5, { kind: 'error', title: 'boom', detail: null }),
  ];

  /** @type {Record<string, {kinds: import('../../src/protocol.js').TraceKind[], text: string, want: number[]}>} */
  const cases = {
    'no filter shows everything': { kinds: [], text: '', want: [1, 2, 3, 4, 5] },
    'one kind': { kinds: ['tool'], text: '', want: [2, 3] },
    'several kinds': { kinds: ['stderr', 'error'], text: '', want: [4, 5] },
    'text matches the title': { kinds: [], text: 'bash', want: [2] },
    'text matches the detail': { kinds: [], text: 'DENIED', want: [3] },
    'text matches the kind': { kinds: [], text: 'stderr', want: [4] },
    'text is trimmed': { kinds: [], text: '  edit  ', want: [3] },
    'kind and text combine': { kinds: ['tool'], text: 'classifier', want: [2] },
    'nothing matches': { kinds: ['hook'], text: '', want: [] },
    'text with no match': { kinds: [], text: 'zzz', want: [] },
  };
  for (const [name, { kinds, text, want }] of Object.entries(cases)) {
    it(name, () =>
      assert.deepEqual(seqs(filterTrace(entries, { kinds: new Set(kinds), text })), want),
    );
  }

  it('returns the same array when the filter is empty', () => {
    assert.equal(filterTrace(entries, { kinds: new Set(), text: ' ' }), entries);
  });
});

describe('countKinds', () => {
  it('counts every kind, zero included', () => {
    const counts = countKinds([entry(1), entry(2, { kind: 'tool' }), entry(3, { kind: 'tool' })]);
    assert.deepEqual(counts, { sdk: 1, tool: 2, hook: 0, stderr: 0, error: 0 });
  });
});

describe('clockTime and traceLine', () => {
  const stamp = new Date(2026, 0, 2, 3, 4, 5).getTime();

  it('formats local time with zero padding', () => {
    assert.equal(clockTime(stamp), '03:04:05');
  });

  /** @type {Record<string, [TraceEntry, string]>} */
  const cases = {
    'with detail': [
      entry(1, { ts: stamp, kind: 'tool', title: 'Bash', detail: 'allowed by user' }),
      '03:04:05 tool Bash allowed by user',
    ],
    'without detail': [
      entry(1, { ts: stamp, kind: 'error', title: 'boom' }),
      '03:04:05 error boom',
    ],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(traceLine(input), want));
  }
});
