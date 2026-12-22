import { ICON_SMALL } from '../constants.js';
import { revealInvisible } from '../lib/format.js';
import { TASK_KIND_LABELS, TASK_STATUS_LABELS, taskElapsed } from '../lib/tasks.js';
import { make, reconcile } from './dom.js';
import { iconButton } from './buttons.js';
import { createPopover } from './popover.js';

/** @typedef {import('../../../protocol.js').BackgroundTask} BackgroundTask */

/**
 * @param {BackgroundTask} task
 * @param {boolean} stopping
 * @param {() => void} onStop
 */
function renderTask(task, stopping, onStop) {
  return make(
    'li',
    { class: 'task' },
    make(
      'div',
      { class: 'task-head' },
      make('span', { class: 'chip task-kind' }, TASK_KIND_LABELS[task.kind] ?? task.kind),
      task.status === 'running'
        ? null
        : make(
            'span',
            { class: 'chip chip-wide tone-warn' },
            TASK_STATUS_LABELS[task.status] ?? task.status,
          ),
      make('span', { class: 'task-elapsed' }),
      iconButton({
        icon: 'stop',
        size: ICON_SMALL,
        label: 'Stop task',
        tooltip: 'Stop',
        className: 'small task-stop',
        onClick: onStop,
        attributes: { disabled: stopping },
      }),
    ),
    make('p', { class: 'task-description' }, revealInvisible(task.description)),
    task.lastProgress === null
      ? null
      : make('p', { class: 'task-progress' }, revealInvisible(task.lastProgress)),
  );
}

/**
 * @param {object} deps
 * @param {(taskId: string) => Promise<boolean>} deps.onStop false when it failed
 */
export function createTaskPopover({ onStop }) {
  const list = make('ul', { class: 'task-list' });
  const popover = createPopover({
    title: 'Running in background',
    label: 'Background tasks',
    children: [list],
  });

  /** @type {Set<string>} tasks asked to stop, until they leave the list or the request fails */
  const stopping = new Set();
  /** @type {BackgroundTask[]} */
  let shown = [];
  let shownAt = 0;

  function draw() {
    const byId = new Map(shown.map((task) => [task.taskId, task]));
    for (const taskId of stopping) {
      if (!byId.has(taskId)) {
        stopping.delete(taskId);
      }
    }
    /** @param {string} taskId */
    const taskOf = (taskId) => /** @type {BackgroundTask} */ (byId.get(taskId));
    // The elapsed time is left out of the signature and written in place, so a focused Stop
    // button is not replaced on every tick
    reconcile(
      list,
      shown.map((task) => task.taskId),
      (taskId) => {
        const task = taskOf(taskId);
        return [
          task.kind,
          task.status,
          task.description,
          task.lastProgress,
          stopping.has(taskId),
        ].join('|');
      },
      (taskId) => renderTask(taskOf(taskId), stopping.has(taskId), () => stop(taskId)),
    );
    list.querySelectorAll('.task-elapsed').forEach((node, index) => {
      const elapsed = taskElapsed(shown[index].startedAt, shownAt);
      if (node.textContent !== elapsed) {
        node.textContent = elapsed;
      }
    });
  }

  /** @param {string} taskId */
  async function stop(taskId) {
    stopping.add(taskId);
    draw();
    if (!(await onStop(taskId))) {
      stopping.delete(taskId);
      draw();
    }
  }

  return {
    el: popover.el,
    /**
     * @param {object} view
     * @param {boolean} view.open
     * @param {BackgroundTask[]} view.tasks
     * @param {number} view.now
     */
    update({ open, tasks, now }) {
      popover.toggle(open, () => {
        shown = tasks;
        shownAt = now;
        draw();
      });
    },
  };
}
