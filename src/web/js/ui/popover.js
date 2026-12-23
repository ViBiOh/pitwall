import { make } from './dom.js';

/**
 * The panel a header button opens: a focusable dialog, hidden until `toggle` opens it, that
 * takes the focus when it opens.
 * @param {object} deps
 * @param {string} deps.title heading text
 * @param {string} [deps.label] accessible name, the title by default
 * @param {string} [deps.className] classes besides `popover`
 * @param {import('./dom.js').Child[]} deps.children what follows the heading
 * @param {() => HTMLElement} [deps.focusTarget] what takes the focus on opening, the panel by default
 */
export function createPopover({ title, label = title, className, children, focusTarget }) {
  const heading = make('h2', { class: 'popover-title' }, title);
  const root = make(
    'div',
    {
      class: className === undefined ? 'popover surface' : `popover surface ${className}`,
      role: 'dialog',
      'aria-label': label,
      tabindex: -1,
      hidden: true,
    },
    heading,
    children,
  );
  return {
    el: root,
    /**
     * Sets the heading, which is also the accessible name.
     * @param {string} text
     */
    retitle(text) {
      if (heading.textContent !== text) {
        heading.textContent = text;
        root.setAttribute('aria-label', text);
      }
    },
    /**
     * @param {boolean} open
     * @param {(opened: boolean) => void} draw called while open, with whether it just opened
     * @returns {boolean} whether it is open
     */
    toggle(open, draw) {
      const wasHidden = root.hidden === true;
      root.hidden = !open;
      if (!open) {
        return false;
      }
      draw(wasHidden);
      if (wasHidden) {
        (focusTarget?.() ?? root).focus();
      }
      return true;
    },
  };
}
