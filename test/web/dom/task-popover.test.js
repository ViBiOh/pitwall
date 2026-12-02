import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { task } from '../helpers/events.js';
import { all, focused, installDom, one } from './dom.js';

installDom();
const { createTaskPopover } = await import('../../../src/web/js/ui/task-popover.js');

/** @type {ReturnType<typeof createTaskPopover>} */
let popover;

const NOW = 10_000;
const rows = () => all(popover.el, '.task');

beforeEach(() => {
  installDom();
  popover = createTaskPopover();
});

describe('task popover', () => {
  it('stays hidden and draws nothing while closed', () => {
    popover.update([task()], false, NOW);
    assert.equal(popover.el.hidden, true);
    assert.equal(rows().length, 0);
  });

  it('lists every task with its kind, elapsed time and description', () => {
    popover.update(
      [
        task({ taskId: 'a', description: 'npm test' }),
        task({
          taskId: 'b',
          kind: 'subagent',
          description: 'review',
          lastProgress: 'reading files',
        }),
      ],
      true,
      NOW,
    );
    assert.equal(popover.el.hidden, false);
    assert.equal(rows().length, 2);
    assert.match(rows()[0].textContent, /Shell/);
    assert.match(rows()[0].textContent, /9s/);
    assert.match(rows()[0].textContent, /npm test/);
    assert.match(rows()[1].textContent, /Subagent/);
    assert.match(rows()[1].textContent, /reading files/);
  });

  it('marks a task that is not running', () => {
    popover.update([task({ status: 'paused' })], true, NOW);
    assert.match(one(popover.el, '.chip-warn').textContent, /paused/);
  });

  it('shows a description with hidden characters spelled out', () => {
    popover.update([task({ description: 'ls‮gpj.txt' })], true, NOW);
    assert.match(one(popover.el, '.task-description').textContent, /⟨U\+202E⟩/);
  });

  it('takes focus when it opens, once', () => {
    popover.update([task()], true, NOW);
    assert.equal(focused(), popover.el);
    const outside = globalThis.document.body;
    outside.focus();
    popover.update([task()], true, NOW + 1000);
    assert.equal(focused(), outside);
  });

  it('keeps the rows of tasks that did not change', () => {
    popover.update([task({ taskId: 'a' }), task({ taskId: 'b' })], true, NOW);
    const [first, second] = rows();
    popover.update([task({ taskId: 'a' }), task({ taskId: 'b', lastProgress: 'more' })], true, NOW);
    assert.equal(rows()[0], first);
    assert.notEqual(rows()[1], second);
  });

  it('drops the row of a task that ended', () => {
    popover.update([task({ taskId: 'a' }), task({ taskId: 'b' })], true, NOW);
    popover.update([task({ taskId: 'b' })], true, NOW);
    assert.equal(rows().length, 1);
  });
});
