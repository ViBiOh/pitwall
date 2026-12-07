import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_EFFORT,
  effortChoices,
  modelChoices,
  modelLabel,
} from '../../src/web/js/lib/models.js';

/** @typedef {import('../../src/protocol.js').ModelOption} ModelOption */
/** @typedef {import('../../src/protocol.js').EffortLevel} EffortLevel */

/**
 * @param {string} value
 * @param {string} name
 * @param {string|null} resolved
 * @param {{description?: string, efforts?: EffortLevel[]}} [extra]
 * @returns {ModelOption}
 */
const option = (value, name, resolved, { description = '', efforts = [] } = {}) => ({
  value,
  name,
  resolved,
  description,
  efforts,
});

const DEFAULT = option('default', 'Default (recommended)', 'claude-opus-5-5', {
  description: 'Opus 5.5',
  efforts: ['low', 'high', 'max'],
});
const OPUS = option('opus', 'Opus 5.5', 'claude-opus-5-5', { efforts: ['low', 'high', 'max'] });
const SONNET = option('sonnet', 'Sonnet 5.5', 'claude-sonnet-5-5', {
  description: 'Fast',
  efforts: ['low', 'high'],
});
const HAIKU = option('haiku', 'Haiku 5.5', 'claude-haiku-5-5');

test('the label matches what the model selector shows, without the default mark', () => {
  const cases = {
    'default with an alias for the same model': {
      models: [DEFAULT, OPUS, SONNET],
      model: 'default',
      wanted: 'Opus 5.5',
    },
    'default with no alias for its model': {
      models: [DEFAULT, SONNET],
      model: 'default',
      wanted: 'claude-opus-5-5',
    },
    'default whose model is unknown': {
      models: [option('default', 'Default (recommended)', null)],
      model: 'default',
      wanted: 'Default',
    },
    'an alias': { models: [DEFAULT, OPUS, SONNET], model: 'sonnet', wanted: 'Sonnet 5.5' },
    'a model id that an alias stands for': {
      models: [DEFAULT, OPUS, SONNET],
      model: 'claude-sonnet-5-5',
      wanted: 'Sonnet 5.5',
    },
    'a model missing from the list': {
      models: [DEFAULT, OPUS],
      model: 'claude-haiku-5-5',
      wanted: 'claude-haiku-5-5',
    },
    'no list yet': { models: [], model: 'claude-opus-5-5', wanted: 'claude-opus-5-5' },
  };
  for (const [name, { models, model, wanted }] of Object.entries(cases)) {
    assert.equal(modelLabel(models, model), wanted, name);
  }
});

test('the model choices mark the default and show the alias of the reported model', () => {
  const cases = {
    'the alias of the default model, in place of the default': {
      models: [DEFAULT, OPUS, SONNET],
      model: 'claude-opus-5-5',
      wanted: {
        choices: [
          { value: 'opus', label: 'Opus 5.5 ★', title: 'Opus 5.5 ★, the default model' },
          { value: 'sonnet', label: 'Sonnet 5.5', title: 'Sonnet 5.5: Fast' },
        ],
        value: 'opus',
      },
    },
    'the default named by its model id without such an alias': {
      models: [DEFAULT, SONNET],
      model: 'default',
      wanted: {
        choices: [
          {
            value: 'default',
            label: 'claude-opus-5-5 ★',
            title: 'claude-opus-5-5 ★, the default model: Opus 5.5',
          },
          { value: 'sonnet', label: 'Sonnet 5.5', title: 'Sonnet 5.5: Fast' },
        ],
        value: 'default',
      },
    },
  };
  for (const [name, { models, model, wanted }] of Object.entries(cases)) {
    assert.deepEqual(modelChoices(models, model), wanted, name);
  }
});

test('the effort choices are the levels of the shown model after its default', () => {
  const DEFAULT_CHOICE = {
    value: DEFAULT_EFFORT,
    label: 'Default effort',
    title: "Effort: the model's default",
  };
  const cases = {
    'the default model by its id': {
      models: [DEFAULT, OPUS, SONNET],
      model: 'claude-opus-5-5',
      effort: null,
      wanted: {
        choices: [
          DEFAULT_CHOICE,
          { value: 'low', label: 'Low effort', title: 'Effort: low' },
          { value: 'high', label: 'High effort', title: 'Effort: high' },
          { value: 'max', label: 'Max effort', title: 'Effort: max' },
        ],
        value: DEFAULT_EFFORT,
      },
    },
    'a level the model does not take, left to the select to keep': {
      models: [DEFAULT, SONNET],
      model: 'sonnet',
      effort: 'max',
      wanted: {
        choices: [
          DEFAULT_CHOICE,
          { value: 'low', label: 'Low effort', title: 'Effort: low' },
          { value: 'high', label: 'High effort', title: 'Effort: high' },
        ],
        value: 'max',
      },
    },
    'a model without levels': {
      models: [DEFAULT, HAIKU],
      model: 'haiku',
      effort: 'high',
      wanted: { choices: [], value: 'high' },
    },
    'a model missing from the list': {
      models: [DEFAULT],
      model: 'claude-other',
      effort: null,
      wanted: { choices: [], value: DEFAULT_EFFORT },
    },
  };
  for (const [name, { models, model, effort, wanted }] of Object.entries(cases)) {
    assert.deepEqual(
      effortChoices(models, model, /** @type {EffortLevel|null} */ (effort)),
      wanted,
      name,
    );
  }
});
