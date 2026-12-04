import { oneLine, revealInvisible } from '../lib/format.js';
import { arrangeModels, shownModel } from '../lib/models.js';
import { make } from './dom.js';

/** @typedef {import('../../../protocol.js').ModelOption} ModelOption */

/**
 * @param {object} deps
 * @param {(model: string) => Promise<string|null>} deps.onChange resolves the model now in effect, null when the change failed
 */
export function createModelSelect({ onChange }) {
  const select = /** @type {HTMLSelectElement} */ (
    make('select', { class: 'mode-select model-select', 'aria-label': 'Model' })
  );
  let optionsKey = '';
  let confirmed = '';
  /** @type {string|null} */
  let picked = null;
  /** @type {ReturnType<typeof arrangeModels>} */
  let shown = { options: [], starred: null, merged: null };

  const syncTitle = () => {
    const entry = shown.options.find(({ option }) => option.value === select.value);
    if (!entry) {
      select.title = `Model: ${select.value}`;
      return;
    }
    const name =
      entry.option.value === shown.starred ? `${entry.label}, the default model` : entry.label;
    select.title = [name, entry.option.description].filter(Boolean).join(': ');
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
     * @param {ModelOption[]} models
     * @param {string} model what the server reports
     */
    update(models, model) {
      const arranged = arrangeModels(models);
      const reported = shownModel(arranged, model);
      const known = arranged.options.some(({ option }) => option.value === reported);
      const key = `${known ? '' : reported}\n${models.map((option) => `${option.value}\t${option.name}\t${option.resolved}`).join('\n')}`;
      if (optionsKey !== key) {
        optionsKey = key;
        shown = arranged;
        select.replaceChildren(
          ...(known
            ? []
            : [make('option', { value: reported }, oneLine(revealInvisible(reported)))]),
          ...arranged.options.map(({ option, label }) =>
            make(
              'option',
              { value: option.value, title: option.description },
              oneLine(revealInvisible(label)),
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
