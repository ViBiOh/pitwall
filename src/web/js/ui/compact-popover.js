import { make } from './dom.js';
import { createPopover } from './popover.js';

/**
 * @param {object} deps
 * @param {() => void} deps.onConfirm
 */
export function createCompactPopover({ onConfirm }) {
  const usage = make('p', { class: 'compact-usage' });
  const confirm = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'button', class: 'primary small' }, 'Compact')
  );
  confirm.addEventListener('click', () => onConfirm());
  const note = make('p', { class: 'popover-note muted' });
  const popover = createPopover({
    title: 'Compact the conversation',
    className: 'compact-popover',
    focusTarget: () => confirm,
    children: [usage, note, make('div', { class: 'compact-actions' }, confirm)],
  });

  return {
    el: popover.el,
    /**
     * @param {object} view
     * @param {boolean} view.open
     * @param {string} view.label what the context meter says
     * @param {string} view.agent what the UI calls the agent of the session
     */
    update({ open, label, agent }) {
      popover.toggle(open, () => {
        note.textContent = `${agent} replaces the history it sends with a summary, to free context. Autocompact is off for this session. The full transcript stays on disk.`;
        if (usage.textContent !== label) {
          usage.textContent = label;
        }
      });
    },
  };
}
