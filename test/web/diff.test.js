import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { diffLines, diffStats, fromStructuredPatch, toHunks } from '../../src/web/js/lib/diff.js';

/**
 * @param {number} seed
 * @returns {() => number}
 */
function mulberry32(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {{op: string, text: string}[]} rows
 * @param {string[]} ops
 */
const side = (rows, ops) => rows.filter((row) => ops.includes(row.op)).map((row) => row.text);

/**
 * @param {{rows: {oldNo: number|null, newNo: number|null}[]}} hunk
 * @returns {number[]} first line and line count of the old side, then of the new side
 */
function rangeOf(hunk) {
  const olds = hunk.rows.flatMap((row) => (row.oldNo === null ? [] : [row.oldNo]));
  const news = hunk.rows.flatMap((row) => (row.newNo === null ? [] : [row.newNo]));
  return [olds[0] ?? 0, olds.length, news[0] ?? 0, news.length];
}

describe('diffLines', () => {
  const cases = {
    identical: { a: 'a\nb\nc', b: 'a\nb\nc', added: 0, removed: 0 },
    'empty to text': { a: '', b: 'x\ny', added: 2, removed: 0 },
    'text to empty': { a: 'x\ny', b: '', added: 0, removed: 2 },
    'both empty': { a: '', b: '', added: 0, removed: 0 },
    'single change': { a: 'a\nb\nc', b: 'a\nB\nc', added: 1, removed: 1 },
    'insert at start': { a: 'b\nc', b: 'a\nb\nc', added: 1, removed: 0 },
    'insert at end': { a: 'a\nb', b: 'a\nb\nc', added: 1, removed: 0 },
    'delete in the middle': { a: 'a\nb\nc\nd', b: 'a\nd', added: 0, removed: 2 },
    'trailing newline added': { a: 'a', b: 'a\n', added: 1, removed: 0 },
    'trailing newline removed': { a: 'a\n', b: 'a', added: 0, removed: 1 },
    'CRLF kept in the text': { a: 'a\r\nb', b: 'a\r\nc', added: 1, removed: 1 },
    swap: { a: 'a\nb', b: 'b\na', added: 1, removed: 1 },
  };

  for (const [name, { a, b, added, removed }] of Object.entries(cases)) {
    it(name, () => {
      const { rows, approximate } = diffLines(a, b);
      assert.equal(approximate, false);
      assert.deepEqual(diffStats(rows), { added, removed });
      assert.deepEqual(side(rows, ['eq', 'del']), a === '' ? [] : a.split('\n'));
      assert.deepEqual(side(rows, ['eq', 'add']), b === '' ? [] : b.split('\n'));
    });
  }

  it('keeps CR characters', () => {
    const { rows } = diffLines('a\r\nb', 'a\r\nc');
    assert.equal(rows[0].text, 'a\r');
  });

  it('numbers lines on both sides', () => {
    const { rows } = diffLines('a\nb\nc', 'a\nx\nc');
    assert.deepEqual(
      rows.map((row) => [row.op, row.oldNo, row.newNo]),
      [
        ['eq', 1, 1],
        ['del', 2, null],
        ['add', null, 2],
        ['eq', 3, 3],
      ],
    );
  });

  it('is correct on 500 random cases', () => {
    const random = mulberry32(42);
    const alphabet = ['a', 'b', 'c', 'd', 'e', ''];
    const make = () =>
      Array.from(
        { length: Math.floor(random() * 14) },
        () => alphabet[Math.floor(random() * alphabet.length)],
      ).join('\n');
    for (let round = 0; round < 500; round++) {
      const before = make();
      const after = make();
      const { rows } = diffLines(before, after);
      const left = before === '' ? [] : before.split('\n');
      const right = after === '' ? [] : after.split('\n');
      const pair = JSON.stringify([before, after]);
      assert.deepEqual(side(rows, ['eq', 'del']), left, `old side of ${pair}`);
      assert.deepEqual(side(rows, ['eq', 'add']), right, `new side of ${pair}`);
    }
  });

  it('produces a minimal script', () => {
    const { rows } = diffLines('a\nb\nc\nd\ne', 'a\nc\nd\nx\ne');
    assert.deepEqual(diffStats(rows), { added: 1, removed: 1 });
  });

  it('falls back to a full replacement beyond the edit distance cap', () => {
    const before = Array.from({ length: 50 }, (_slot, i) => `a${i}`).join('\n');
    const after = Array.from({ length: 50 }, (_slot, i) => `b${i}`).join('\n');
    const { rows, approximate } = diffLines(before, after, { maxD: 10 });
    assert.equal(approximate, true);
    assert.deepEqual(diffStats(rows), { added: 50, removed: 50 });
    assert.deepEqual(
      rows.map((row) => row.op),
      [...Array(50).fill('del'), ...Array(50).fill('add')],
    );
  });

  it('falls back beyond the line cap', () => {
    const long = Array.from({ length: 30 }, (_slot, i) => `a${i}`).join('\n');
    const { approximate } = diffLines(long, 'x', { maxLines: 20 });
    assert.equal(approximate, true);
  });

  it('keeps the common prefix and suffix when approximating', () => {
    const { rows, approximate } = diffLines('keep\nold1\nold2\nend', 'keep\nnew1\nnew2\nend', {
      maxD: 1,
    });
    assert.equal(approximate, true);
    assert.equal(rows[0].op, 'eq');
    assert.equal(rows.at(-1)?.op, 'eq');
  });
});

describe('toHunks', () => {
  const lines = (/** @type {number} */ count) =>
    Array.from({ length: count }, (_slot, i) => `line${i + 1}`);

  it('returns no hunks when nothing changed', () => {
    const { rows } = diffLines('a\nb', 'a\nb');
    assert.deepEqual(toHunks(rows), { hunks: [], skippedAfter: 2 });
  });

  it('adds three lines of context and reports skipped lines', () => {
    const old = lines(30);
    const next = [...old];
    next[14] = 'changed';
    const { hunks, skippedAfter } = toHunks(diffLines(old.join('\n'), next.join('\n')).rows);
    assert.equal(hunks.length, 1);
    assert.equal(hunks[0].skippedBefore, 11);
    assert.deepEqual(rangeOf(hunks[0]), [12, 7, 12, 7]);
    assert.equal(skippedAfter, 30 - 18);
  });

  it('merges hunks whose gap is 6 lines or fewer', () => {
    const old = lines(30);
    const near = [...old];
    near[5] = 'x';
    near[12] = 'y';
    assert.equal(toHunks(diffLines(old.join('\n'), near.join('\n')).rows).hunks.length, 1);

    const far = [...old];
    far[5] = 'x';
    far[13] = 'y';
    const { hunks } = toHunks(diffLines(old.join('\n'), far.join('\n')).rows);
    assert.equal(hunks.length, 2);
    assert.equal(hunks[1].skippedBefore, 1);
  });

  it('describes a pure insertion into an empty file', () => {
    const { hunks } = toHunks(diffLines('', 'a\nb').rows);
    assert.deepEqual(rangeOf(hunks[0]), [0, 0, 1, 2]);
  });
});

describe('fromStructuredPatch', () => {
  it('maps lines with their real numbers and skips markers', () => {
    const { hunks } = fromStructuredPatch([
      {
        oldStart: 10,
        oldLines: 3,
        newStart: 10,
        newLines: 3,
        lines: [' keep', '-gone', '+here', '\\ No newline at end of file', ' tail'],
      },
      { oldStart: 40, oldLines: 1, newStart: 40, newLines: 2, lines: [' a', '+b'] },
    ]);
    assert.deepEqual(
      hunks[0].rows.map((row) => [row.op, row.text, row.oldNo, row.newNo]),
      [
        ['eq', 'keep', 10, 10],
        ['del', 'gone', 11, null],
        ['add', 'here', null, 11],
        ['eq', 'tail', 12, 12],
      ],
    );
    assert.deepEqual(rangeOf(hunks[0]), [10, 3, 10, 3]);
    assert.equal(hunks[0].skippedBefore, 9);
    assert.equal(hunks[1].skippedBefore, 40 - 12 - 1);
  });
});

describe('diffStats', () => {
  it('counts additions and removals', () => {
    assert.deepEqual(diffStats(diffLines('a\nb', 'a\nc\nd').rows), { added: 2, removed: 1 });
  });
});
