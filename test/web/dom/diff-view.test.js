import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, installDom, one } from './dom.js';

installDom();
const { isRowCapped, renderDiff } = await import('../../../src/web/js/ui/diff-view.js');
const { diffLines, toHunks } = await import('../../../src/web/js/lib/diff.js');
const { DIFF_MAX_RENDERED_ROWS } = await import('../../../src/web/js/constants.js');

/**
 * @param {string} before
 * @param {string} after
 */
const setOf = (before, after) => toHunks(diffLines(before, after).rows);
const lines = (/** @type {number} */ count, prefix = 'line') =>
  Array.from({ length: count }, (_slot, index) => `${prefix} ${index}`).join('\n');

beforeEach(() => {
  installDom();
});

describe('renderDiff', () => {
  it('is a labelled group of rows with marks, numbers and text', () => {
    const root = renderDiff(setOf('keep\nold\nend', 'keep\nnew\nend'));
    assert.equal(root.getAttribute('role'), 'group');
    assert.equal(root.getAttribute('aria-label'), 'Diff');
    const rows = all(root, '.diff-row');
    assert.deepEqual(
      rows.map((row) => row.className),
      ['diff-row diff-eq', 'diff-row diff-del', 'diff-row diff-add', 'diff-row diff-eq'],
    );
    assert.deepEqual(
      rows.map((row) => one(row, '.diff-text').textContent),
      ['keep', 'old', 'new', 'end'],
    );
    assert.equal(all(rows[1], '.diff-no')[0].textContent, '2');
    assert.equal(all(rows[1], '.diff-no')[1].textContent, '');
    assert.equal(all(rows[2], '.diff-no')[1].textContent, '2');
    assert.equal(one(rows[1], '.diff-mark').textContent, '−');
    assert.equal(one(rows[2], '.diff-mark').textContent, '+');
  });

  it('hides the marks from assistive technology, as the row class carries the meaning', () => {
    const root = renderDiff(setOf('a', 'b'));
    assert.ok(all(root, '.diff-mark').every((mark) => mark.getAttribute('aria-hidden') === 'true'));
  });

  it('shows hidden characters in a line spelled out', () => {
    const root = renderDiff(setOf('', 'rm‮gpj'));
    assert.match(one(root, '.diff-text').textContent, /⟨U\+202E⟩/);
  });

  it('shows text as text, never as markup', () => {
    const root = renderDiff(setOf('', '<img src=x onerror=1>'));
    assert.equal(root.querySelector('img'), null);
    assert.equal(one(root, '.diff-text').textContent, '<img src=x onerror=1>');
  });

  it('says how many unchanged lines each gap hides', () => {
    const before = `${lines(30, 'top')}\nold\n${lines(30, 'bottom')}`;
    const after = `${lines(30, 'top')}\nnew\n${lines(30, 'bottom')}`;
    const gaps = all(renderDiff(setOf(before, after)), '.diff-gap').map((gap) => gap.textContent);
    assert.equal(gaps.length, 2);
    assert.ok(gaps.every((gap) => /^⋯ \d+ unchanged lines$/.test(gap)));
  });

  it('uses the singular for one hidden line', () => {
    const set = { hunks: [{ rows: [], skippedBefore: 1 }], skippedAfter: 0 };
    assert.equal(one(renderDiff(set), '.diff-gap').textContent, '⋯ 1 unchanged line');
  });

  it('notes a change drawn as a full replacement', () => {
    const root = renderDiff(setOf('a', 'b'), { approximate: true });
    assert.equal(
      all(root, '.diff-gap').at(-1).textContent,
      'Large change: shown as a full replacement',
    );
  });

  it('stops at the row cap and says how many rows are not shown', () => {
    const extra = 25;
    const set = setOf('', lines(DIFF_MAX_RENDERED_ROWS + extra));
    assert.equal(isRowCapped(set), true);
    const root = renderDiff(set);
    assert.equal(all(root, '.diff-row').length, DIFF_MAX_RENDERED_ROWS);
    assert.equal(all(root, '.diff-gap').at(-1).textContent, `⋯ ${extra} more lines not shown`);
  });

  it('shows no separator for a hunk that comes after the cap', () => {
    const rows = Array.from({ length: DIFF_MAX_RENDERED_ROWS }, (_slot, index) => ({
      op: /** @type {const} */ ('add'),
      oldNo: null,
      newNo: index + 1,
      text: `line ${index}`,
    }));
    const root = renderDiff({
      hunks: [
        { skippedBefore: 0, rows },
        { skippedBefore: 40, rows: rows.slice(0, 3) },
      ],
      skippedAfter: 0,
    });
    const gaps = all(root, '.diff-gap').map((gap) => gap.textContent);
    assert.deepEqual(gaps, ['⋯ 3 more lines not shown']);
  });

  it('is not capped below the limit', () => {
    assert.equal(isRowCapped(setOf('', lines(10))), false);
  });
});
