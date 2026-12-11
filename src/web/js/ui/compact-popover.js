import { make } from './dom.js';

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
  const root = make(
    'div',
    {
      class: 'popover compact-popover',
      role: 'dialog',
      'aria-label': 'Compact the conversation',
      tabindex: -1,
      hidden: true,
    },
    make('h2', { class: 'popover-title' }, 'Compact the conversation'),
    usage,
    make(
      'p',
      { class: 'popover-note muted' },
      'Claude Code replaces the history it sends with a summary, to free context. Autocompact is off for this session. The full transcript stays on disk.',
    ),
    make('div', { class: 'compact-actions' }, confirm),
  );

  return {
    el: root,
    /**
     * @param {string} label what the context meter says
     * @param {boolean} open
     */
    update(label, open) {
      const wasHidden = root.hidden;
      root.hidden = !open;
      if (!open) {
        return;
      }
      if (usage.textContent !== label) {
        usage.textContent = label;
      }
      if (wasHidden) {
        confirm.focus();
      }
    },
  };
}
