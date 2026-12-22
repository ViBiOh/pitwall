import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { task } from '../helpers/wire-events.js';
import { all, focused, installDom, one, pause } from './dom.js';

installDom();
const { createTaskPopover } = await import('../../../src/web/js/ui/task-popover.js');

/** @type {ReturnType<typeof createTaskPopover>} */
let popover;
/** @type {string[]} */
let stopped;
let stopAnswer = true;

const NOW = 10_000;
const rows = () => all(popover.el, '.task');

beforeEach(() => {
  installDom();
  stopped = [];
  stopAnswer = true;
  popover = createTaskPopover({
    onStop: async (taskId) => {
      stopped.push(taskId);
      return stopAnswer;
    },
  });
});

describe('task popover', () => {
  it('stays hidden and draws nothing while closed', () => {
    popover.update({ open: false, tasks: [task()], now: NOW });
    assert.equal(popover.el.hidden, true);
    assert.equal(rows().length, 0);
  });

  it('lists every task with its kind, elapsed time and description', () => {
    popover.update({
      open: true,
      now: NOW,
      tasks: [
        task({ taskId: 'a', description: 'npm test' }),
        task({
          taskId: 'b',
          kind: 'subagent',
          description: 'review',
          lastProgress: 'reading files',
        }),
      ],
    });
    assert.equal(popover.el.hidden, false);
    assert.equal(rows().length, 2);
    assert.match(rows()[0].textContent, /Shell/);
    assert.match(rows()[0].textContent, /9s/);
    assert.match(rows()[0].textContent, /npm test/);
    assert.match(rows()[1].textContent, /Subagent/);
    assert.match(rows()[1].textContent, /reading files/);
  });

  it('marks a task that is not running', () => {
    popover.update({ open: true, tasks: [task({ status: 'paused' })], now: NOW });
    assert.match(one(popover.el, '.tone-warn').textContent, /paused/);
  });

  it('shows a description with hidden characters spelled out', () => {
    popover.update({ open: true, tasks: [task({ description: 'ls‮gpj.txt' })], now: NOW });
    assert.match(one(popover.el, '.task-description').textContent, /⟨U\+202E⟩/);
  });

  it('takes focus when it opens, once', () => {
    popover.update({ open: true, tasks: [task()], now: NOW });
    assert.equal(focused(), popover.el);
    const outside = globalThis.document.body;
    outside.focus();
    popover.update({ open: true, tasks: [task()], now: NOW });
    assert.equal(focused(), outside);
  });

  it('keeps the rows of tasks that did not change', () => {
    popover.update({ open: true, tasks: [task({ taskId: 'a' }), task({ taskId: 'b' })], now: NOW });
    const [first, second] = rows();
    popover.update({
      open: true,
      tasks: [task({ taskId: 'a' }), task({ taskId: 'b', lastProgress: 'more' })],
      now: NOW,
    });
    assert.equal(rows()[0], first);
    assert.notEqual(rows()[1], second);
  });

  it('ticks the elapsed time without redrawing the row', () => {
    popover.update({ open: true, tasks: [task({ taskId: 'a' })], now: NOW });
    const [row] = rows();
    popover.update({ open: true, tasks: [task({ taskId: 'a' })], now: NOW + 60_000 });
    assert.equal(rows()[0], row);
    assert.match(one(popover.el, '.task-elapsed').textContent, /1m/);
  });

  it('leaves the elapsed text node alone while the text is unchanged', () => {
    popover.update({ open: true, tasks: [task({ taskId: 'a' })], now: NOW });
    const text = one(popover.el, '.task-elapsed').childNodes[0];
    popover.update({ open: true, tasks: [task({ taskId: 'a' })], now: NOW });
    assert.equal(one(popover.el, '.task-elapsed').childNodes[0], text);
  });

  it('stops a task and keeps its button disabled until the task leaves the list', async () => {
    popover.update({ open: true, tasks: [task({ taskId: 'a' }), task({ taskId: 'b' })], now: NOW });
    all(popover.el, '.task-stop')[1].click();
    await pause();
    assert.deepEqual(stopped, ['b']);
    assert.deepEqual(
      all(popover.el, '.task-stop').map((button) => button.disabled),
      [false, true],
    );
    popover.update({ open: true, tasks: [task({ taskId: 'a' })], now: NOW });
    assert.equal(one(popover.el, '.task-stop').disabled, false);
  });

  it('gives the button back when the stop failed', async () => {
    stopAnswer = false;
    popover.update({ open: true, tasks: [task({ taskId: 'a' })], now: NOW });
    one(popover.el, '.task-stop').click();
    await pause();
    assert.deepEqual(stopped, ['a']);
    assert.equal(one(popover.el, '.task-stop').disabled, false);
  });

  it('drops the row of a task that ended', () => {
    popover.update({ open: true, tasks: [task({ taskId: 'a' }), task({ taskId: 'b' })], now: NOW });
    popover.update({ open: true, tasks: [task({ taskId: 'b' })], now: NOW });
    assert.equal(rows().length, 1);
  });
});
