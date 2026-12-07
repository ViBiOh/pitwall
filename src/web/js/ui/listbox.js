import { make } from './dom.js';

/**
 * Marks one row of a listbox as the active one and has the input name it, while the input keeps
 * the focus.
 * @param {HTMLElement} input
 * @param {HTMLElement[]} rows
 * @param {number} active
 */
export function markActive(input, rows, active) {
  rows.forEach((row, index) => row.setAttribute('aria-selected', String(index === active)));
  const current = rows[active];
  if (current === undefined) {
    input.removeAttribute('aria-activedescendant');
    return;
  }
  input.setAttribute('aria-activedescendant', current.getAttribute('id') ?? '');
  current.scrollIntoView?.({ block: 'nearest' });
}

/**
 * @param {object} options
 * @param {string} options.id
 * @param {string} options.className
 * @param {() => void} options.onPick
 * @param {...(string|HTMLElement|null)} children
 * @returns {HTMLElement}
 */
export function optionRow({ id, className, onPick }, ...children) {
  return make(
    'li',
    {
      class: className,
      id,
      role: 'option',
      on: {
        // Keeps the focus, and so the caret, in the input
        pointerdown: (event) => event.preventDefault(),
        click: onPick,
      },
    },
    ...children,
  );
}
