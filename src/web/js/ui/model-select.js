import { oneLine, revealInvisible } from '../lib/format.js';
import { make } from './dom.js';

/** @typedef {import('../../../protocol.js').ModelOption} ModelOption */

// The top bar has room for the name only
const RECOMMENDED_RE = /\s*\(recommended\)\s*$/i;

const DEFAULT_VALUE = 'default';
const DEFAULT_MARK = '★';

/** @param {ModelOption} option */
const shortName = (option) => option.name.replace(RECOMMENDED_RE, '') || option.value;

/**
 * The default row only says "Default", so when an alias resolves to the same model that alias
 * stands in for it, marked, and the model appears once.
 * @param {ModelOption[]} models
 * @returns {{options: {option: ModelOption, label: string}[], starred: string | null, merged: string | null}}
 *   starred: value of the row marked as the default; merged: that row when the default row was dropped for it
 */
function arrange(models) {
  const fallback = models.find((option) => option.value === DEFAULT_VALUE);
  const twin = fallback
    ? models.find(
        (other) =>
          other !== fallback && other.resolved !== null && other.resolved === fallback.resolved,
      )
    : undefined;
  const starred = twin ?? fallback;
  const options = models
    .filter((option) => !twin || option !== fallback)
    .map((option) => {
      if (option !== starred) {
        return { option, label: shortName(option) };
      }
      const name = option === fallback ? (option.resolved ?? shortName(option)) : shortName(option);
      return { option, label: `${name} ${DEFAULT_MARK}` };
    });
  return { options, starred: starred?.value ?? null, merged: twin?.value ?? null };
}

/**
 * system/init reports a model id, so the option whose alias stands for it is the one shown.
 * @param {ModelOption[]} options
 * @param {string | null} merged
 * @param {string} model
 * @returns {string}
 */
function optionFor(options, merged, model) {
  if (merged !== null && model === DEFAULT_VALUE) {
    return merged;
  }
  const option =
    options.find((candidate) => candidate.value === model) ??
    options.find((candidate) => candidate.resolved === model);
  return option?.value ?? model;
}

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
  /** @type {ReturnType<typeof arrange>} */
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
      const arranged = arrange(models);
      const reported = optionFor(
        arranged.options.map(({ option }) => option),
        arranged.merged,
        model,
      );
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
