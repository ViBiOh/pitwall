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
  const popover = createPopover({
    title: 'Compact the conversation',
    className: 'compact-popover',
    focusTarget: () => confirm,
    children: [
      usage,
      make(
        'p',
        { class: 'popover-note muted' },
        'Claude Code replaces the history it sends with a summary, to free context. Autocompact is off for this session. The full transcript stays on disk.',
      ),
      make('div', { class: 'compact-actions' }, confirm),
    ],
  });

  return {
    el: popover.el,
    /**
     * @param {object} view
     * @param {boolean} view.open
     * @param {string} view.label what the context meter says
     */
    update({ open, label }) {
      popover.toggle(open, () => {
        if (usage.textContent !== label) {
          usage.textContent = label;
        }
      });
    },
  };
}
