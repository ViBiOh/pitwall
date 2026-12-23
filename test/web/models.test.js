import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effortChoices, modelChoices, modelLabel } from '../../src/web/js/lib/models.js';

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

/** @type {import('../../src/protocol.js').ModelOption} */
const PI_MODEL = {
  value: 'openai/gpt-6',
  resolved: 'gpt-6',
  name: 'GPT-6',
  description: 'openai',
  efforts: ['off', 'minimal', 'low', 'high'],
};

test('the effort choices are the levels of the shown model', () => {
  const LOW = { value: 'low', label: 'Low', title: 'Effort: low' };
  const HIGH = { value: 'high', label: 'High', title: 'Effort: high' };
  const MAX = { value: 'max', label: 'Max', title: 'Effort: max' };
  const cases = {
    'the default model by its id': {
      models: [DEFAULT, OPUS, SONNET],
      model: 'claude-opus-5-5',
      effort: 'high',
      wanted: { choices: [LOW, HIGH, MAX], value: 'high' },
    },
    'a level above the levels of the model, lowered to its highest': {
      models: [DEFAULT, SONNET],
      model: 'sonnet',
      effort: 'max',
      wanted: { choices: [LOW, HIGH], value: 'high' },
    },
    'a level between two levels of the model, lowered to the one below': {
      models: [DEFAULT, OPUS],
      model: 'opus',
      effort: 'xhigh',
      wanted: { choices: [LOW, HIGH, MAX], value: 'high' },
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
      effort: 'medium',
      wanted: { choices: [], value: 'medium' },
    },
    'a pi model with its thinking levels, off first': {
      models: [PI_MODEL],
      model: 'openai/gpt-6',
      effort: 'minimal',
      wanted: {
        choices: [
          { value: 'off', label: 'Off', title: 'Effort: off' },
          { value: 'minimal', label: 'Minimal', title: 'Effort: minimal' },
          LOW,
          HIGH,
        ],
        value: 'minimal',
      },
    },
    'a pi level the model does not take, lowered to the one below': {
      models: [PI_MODEL],
      model: 'openai/gpt-6',
      effort: 'medium',
      wanted: {
        choices: [
          { value: 'off', label: 'Off', title: 'Effort: off' },
          { value: 'minimal', label: 'Minimal', title: 'Effort: minimal' },
          LOW,
          HIGH,
        ],
        value: 'low',
      },
    },
  };
  for (const [name, { models, model, effort, wanted }] of Object.entries(cases)) {
    assert.deepEqual(
      effortChoices(models, model, /** @type {EffortLevel} */ (effort)),
      wanted,
      name,
    );
  }
});
