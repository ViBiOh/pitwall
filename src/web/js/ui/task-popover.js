import { revealInvisible } from '../lib/format.js';
import { TASK_KIND_LABELS, TASK_STATUS_LABELS, taskElapsed } from '../lib/tasks.js';
import { make, reconcile } from './dom.js';

/** @typedef {import('../../../protocol.js').BackgroundTask} BackgroundTask */

/**
 * @param {BackgroundTask} task
 * @param {number} now
 */
function renderTask(task, now) {
  return make(
    'li',
    { class: 'task' },
    make(
      'div',
      { class: 'task-head' },
      make('span', { class: 'chip task-kind' }, TASK_KIND_LABELS[task.kind] ?? task.kind),
      task.status === 'running'
        ? null
        : make('span', { class: 'chip chip-warn' }, TASK_STATUS_LABELS[task.status] ?? task.status),
      make('span', { class: 'task-elapsed' }, taskElapsed(task.startedAt, now)),
    ),
    make('p', { class: 'task-description' }, revealInvisible(task.description)),
    task.lastProgress === null
      ? null
      : make('p', { class: 'task-progress' }, revealInvisible(task.lastProgress)),
  );
}

export function createTaskPopover() {
  const list = make('ul', { class: 'task-list' });
  const root = make(
    'div',
    {
      class: 'popover',
      role: 'dialog',
      'aria-label': 'Background tasks',
      tabindex: -1,
      hidden: true,
    },
    make('h2', { class: 'popover-title' }, 'Running in background'),
    list,
  );

  return {
    el: root,
    /**
     * @param {BackgroundTask[]} tasks
     * @param {boolean} open
     * @param {number} now
     */
    update(tasks, open, now) {
      const wasHidden = root.hidden;
      root.hidden = !open;
      if (!open) {
        return;
      }
      const byId = new Map(tasks.map((task) => [task.taskId, task]));
      /** @param {string} taskId */
      const taskOf = (taskId) => /** @type {BackgroundTask} */ (byId.get(taskId));
      reconcile(
        list,
        tasks.map((task) => task.taskId),
        (taskId) => {
          const task = taskOf(taskId);
          return [
            task.kind,
            task.status,
            task.description,
            task.lastProgress,
            taskElapsed(task.startedAt, now),
          ].join('|');
        },
        (taskId) => renderTask(taskOf(taskId), now),
      );
      if (wasHidden) {
        root.focus();
      }
    },
  };
}
