import { wrapIndex } from '../lib/listbox.js';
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
 * @param {...import('./dom.js').Child} children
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

/**
 * @param {object} options
 * @param {string} options.listId id of the listbox the input drives
 * @param {string} options.className
 * @param {string} options.name
 * @param {string} options.placeholder
 * @param {string} [options.id]
 * @param {string} [options.label] accessible name, for an input that has no `<label>`
 * @param {string} [options.describedBy]
 * @returns {HTMLInputElement}
 */
export function comboboxInput({ listId, className, name, placeholder, id, label, describedBy }) {
  return /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'text',
      id,
      class: className,
      name,
      role: 'combobox',
      placeholder,
      autocomplete: 'off',
      spellcheck: false,
      'aria-label': label,
      'aria-autocomplete': 'list',
      'aria-expanded': 'true',
      'aria-controls': listId,
      'aria-describedby': describedBy,
    })
  );
}

/**
 * @param {Element} list
 * @returns {HTMLElement[]}
 */
export function optionRows(list) {
  return Array.from(list.querySelectorAll('li'));
}

/**
 * Handles ArrowUp and ArrowDown on the input of a listbox.
 * @param {KeyboardEvent} event
 * @param {number} active the current row, -1 when none is: ArrowUp then goes to the last one
 * @param {number} length
 * @returns {number|null} the row to make active, null when the key is not for the list
 */
export function arrowTarget(event, active, length) {
  if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.isComposing) {
    return null;
  }
  event.preventDefault();
  const step = event.key === 'ArrowDown' ? 1 : -1;
  if (length === 0) {
    return active;
  }
  return active === -1 && step === -1 ? length - 1 : wrapIndex(active, step, length);
}
