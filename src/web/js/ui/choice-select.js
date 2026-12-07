import { oneLine, revealInvisible } from '../lib/format.js';
import { make } from './dom.js';

/** @typedef {import('../lib/models.js').Choice} Choice */

/**
 * @param {object} deps
 * @param {string} deps.name what the select picks, for its label and the title of an unknown value
 * @param {string} deps.className
 * @param {(value: string) => Promise<string|null>} deps.onChange resolves the value now in effect, null when the change failed
 */
export function createChoiceSelect({ name, className, onChange }) {
  const select = /** @type {HTMLSelectElement} */ (
    make('select', { class: `mode-select ${className}`, 'aria-label': name })
  );
  let optionsKey = '';
  let confirmed = '';
  /** @type {string|null} */
  let picked = null;
  /** @type {Choice[]} */
  let shown = [];

  const syncTitle = () => {
    select.title =
      shown.find((choice) => choice.value === select.value)?.title ?? `${name}: ${select.value}`;
  };

  select.addEventListener('change', async () => {
    const choice = select.value;
    picked = choice;
    syncTitle();
    const outcome = await onChange(choice);
    if (outcome === null) {
      picked = null;
      select.value = confirmed;
      syncTitle();
    } else {
      picked = outcome;
    }
  });

  return {
    el: select,
    /**
     * @param {Choice[]} choices
     * @param {string} reported what the server reports, kept as its own option when no choice is it
     */
    update(choices, reported) {
      const known = choices.some((choice) => choice.value === reported);
      const key = `${known ? '' : reported}\n${choices.map((choice) => `${choice.value}\t${choice.label}\t${choice.title}`).join('\n')}`;
      if (optionsKey !== key) {
        optionsKey = key;
        shown = choices;
        select.replaceChildren(
          ...(known
            ? []
            : [make('option', { value: reported }, oneLine(revealInvisible(reported)))]),
          ...choices.map((choice) =>
            make(
              'option',
              { value: choice.value, title: choice.title },
              oneLine(revealInvisible(choice.label)),
            ),
          ),
        );
      }
      // The pick stays on screen until the server's own report catches up with it or moves elsewhere.
      if (picked !== null && (reported === picked || reported !== confirmed)) {
        picked = null;
      }
      confirmed = reported;
      select.value = picked ?? reported;
      syncTitle();
    },
  };
}

/**
 * The icon says what a select picks, so its options can be bare values. It is a mask over
 * `--icon-<name>`, which a theme may point at an SVG of its own.
 * @param {'model'|'effort'|'mode'} name
 * @param {HTMLSelectElement} select hidden on its own, which hides the icon with it
 * @returns {HTMLElement}
 */
export function withIcon(name, select) {
  return make(
    'span',
    { class: 'choice' },
    make('span', { class: `choice-icon choice-icon-${name}`, 'aria-hidden': 'true' }),
    select,
  );
}
