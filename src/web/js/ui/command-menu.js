import { make, setChildren } from './dom.js';

/** @typedef {import('../lib/commands.js').CommandMatch} CommandMatch */

const MENU_ID = 'command-menu';

/**
 * @param {string} text
 * @param {boolean} found
 * @param {number} start
 * @param {number} end
 * @returns {(string|HTMLElement)[]}
 */
function highlighted(text, found, start, end) {
  if (!found) {
    return [text];
  }
  return [
    text.slice(0, start),
    make('span', { class: 'command-found' }, text.slice(start, end)),
    text.slice(end),
  ];
}

/**
 * The list a textarea offers while a command is typed: the textarea keeps focus and names the
 * active row. A textarea cannot take the combobox role, so it says nothing of being expanded.
 * @param {object} deps
 * @param {HTMLTextAreaElement} deps.input
 * @param {(name: string) => void} deps.onPick
 */
export function createCommandMenu({ input, onPick }) {
  const status = make('p', { class: 'command-status muted', hidden: true });
  const list = make('ul', { class: 'command-list', id: MENU_ID, role: 'listbox' });
  const root = make('div', { class: 'command-menu', hidden: true }, status, list);
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', MENU_ID);

  /** @type {CommandMatch[]} */
  let shown = [];
  /** @type {HTMLElement[]} */
  let rows = [];
  let active = 0;

  function syncActive() {
    rows.forEach((row, index) => row.setAttribute('aria-selected', String(index === active)));
    const current = rows[active];
    if (current === undefined) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    input.setAttribute('aria-activedescendant', current.getAttribute('id') ?? '');
    current.scrollIntoView?.({ block: 'nearest' });
  }

  /** @param {boolean} open */
  function setOpen(open) {
    root.hidden = !open;
    if (!open) {
      input.removeAttribute('aria-activedescendant');
    }
  }

  /**
   * @param {CommandMatch} match
   * @param {number} index
   */
  function row({ skill, field, start, end }, index) {
    return make(
      'li',
      {
        class: 'command-option',
        id: `${MENU_ID}-${index}`,
        role: 'option',
        on: {
          // Keeps the focus, and so the caret, in the textarea
          pointerdown: (event) => event.preventDefault(),
          click: () => onPick(skill.name),
        },
      },
      make(
        'span',
        { class: 'command-name' },
        '/',
        ...highlighted(skill.name, field === 'name', start, end),
        skill.argumentHint === ''
          ? null
          : make('span', { class: 'command-hint' }, ` ${skill.argumentHint}`),
      ),
      skill.description === ''
        ? null
        : make(
            'span',
            { class: 'command-description' },
            ...highlighted(skill.description, field === 'description', start, end),
          ),
    );
  }

  return {
    el: root,
    isOpen: () => !root.hidden,
    /** @returns {string|null} the highlighted command */
    current: () => (root.hidden ? null : (shown[active]?.skill.name ?? null)),
    /** @param {CommandMatch[]} matches */
    show(matches) {
      const kept = shown[active]?.skill.name;
      shown = matches;
      active = Math.max(
        0,
        matches.findIndex((match) => match.skill.name === kept),
      );
      status.hidden = true;
      rows = matches.map(row);
      setChildren(list, rows);
      setOpen(matches.length > 0);
      syncActive();
    },
    /** @param {string} text why there is no list to show */
    say(text) {
      shown = [];
      rows = [];
      setChildren(list);
      status.textContent = text;
      status.hidden = false;
      setOpen(true);
      syncActive();
    },
    /** @param {number} step */
    move(step) {
      if (shown.length === 0) {
        return;
      }
      active = (active + step + shown.length) % shown.length;
      syncActive();
    },
    hide() {
      shown = [];
      rows = [];
      setChildren(list);
      setOpen(false);
    },
  };
}
