/** @typedef {import('../../../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../../../protocol.js').EffortLevel} EffortLevel */
/** @typedef {{option: ModelOption, name: string, label: string}} ModelEntry */
/** @typedef {{value: string, label: string, title: string}} Choice */

// The top bar and the sidebar cards have room for the name only
const RECOMMENDED_RE = /\s*\(recommended\)\s*$/i;

const DEFAULT_VALUE = 'default';
const DEFAULT_MARK = '★';

// The value of the choice that leaves the effort to the model, which a select cannot hold as null
export const DEFAULT_EFFORT = '';

/** @type {Record<EffortLevel, string>} */
const EFFORT_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** @param {ModelOption} option */
const shortName = (option) => option.name.replace(RECOMMENDED_RE, '') || option.value;

/**
 * The default row only says "Default", so when an alias resolves to the same model that alias
 * stands in for it, marked, and the model appears once.
 * @param {ModelOption[]} models
 * @returns {{options: ModelEntry[], starred: string | null, merged: string | null}}
 *   starred: value of the row marked as the default; merged: that row when the default row was dropped for it
 */
export function arrangeModels(models) {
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
        const name = shortName(option);
        return { option, name, label: name };
      }
      const name = option === fallback ? (option.resolved ?? shortName(option)) : shortName(option);
      return { option, name, label: `${name} ${DEFAULT_MARK}` };
    });
  return { options, starred: starred?.value ?? null, merged: twin?.value ?? null };
}

/**
 * system/init reports a model id, so the option whose alias stands for it is the one shown.
 * @param {ReturnType<typeof arrangeModels>} arranged
 * @param {string} model
 * @returns {string}
 */
export function shownModel({ options, merged }, model) {
  if (merged !== null && model === DEFAULT_VALUE) {
    return merged;
  }
  const entry =
    options.find((candidate) => candidate.option.value === model) ??
    options.find((candidate) => candidate.option.resolved === model);
  return entry?.option.value ?? model;
}

/**
 * @param {ModelOption[]} models
 * @param {string} model what the server reports
 * @returns {string} the name the model selector shows for it, without the default mark
 */
export function modelLabel(models, model) {
  const arranged = arrangeModels(models);
  const value = shownModel(arranged, model);
  return arranged.options.find((entry) => entry.option.value === value)?.name ?? value;
}

/**
 * @param {ModelOption[]} models
 * @param {string} model what the server reports
 * @returns {{choices: Choice[], value: string}}
 */
export function modelChoices(models, model) {
  const arranged = arrangeModels(models);
  const choices = arranged.options.map(({ option, label }) => {
    const name = option.value === arranged.starred ? `${label}, the default model` : label;
    return {
      value: option.value,
      label,
      title: [name, option.description].filter(Boolean).join(': '),
    };
  });
  return { choices, value: shownModel(arranged, model) };
}

/**
 * @param {ModelOption[]} models
 * @param {string} model what the server reports
 * @param {EffortLevel|null} effort what the server reports, null for the model's default
 * @returns {{choices: Choice[], value: string}} no choices when the model takes no effort
 */
export function effortChoices(models, model, effort) {
  const value = effort ?? DEFAULT_EFFORT;
  const shown = shownModel(arrangeModels(models), model);
  const levels = models.find((option) => option.value === shown)?.efforts ?? [];
  if (levels.length === 0) {
    return { choices: [], value };
  }
  return {
    choices: [
      { value: DEFAULT_EFFORT, label: 'Default effort', title: "Effort: the model's default" },
      ...levels.map((level) => ({
        value: level,
        label: `${EFFORT_LABELS[level]} effort`,
        title: `Effort: ${EFFORT_LABELS[level].toLowerCase()}`,
      })),
    ],
    value,
  };
}
