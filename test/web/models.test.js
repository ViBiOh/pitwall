import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelLabel } from '../../src/web/js/lib/models.js';

/** @typedef {import('../../src/protocol.js').ModelOption} ModelOption */

/**
 * @param {string} value
 * @param {string} name
 * @param {string|null} resolved
 * @returns {ModelOption}
 */
const option = (value, name, resolved) => ({ value, name, resolved, description: '' });

const DEFAULT = option('default', 'Default (recommended)', 'claude-opus-5-5');
const OPUS = option('opus', 'Opus 5.5', 'claude-opus-5-5');
const SONNET = option('sonnet', 'Sonnet 5.5', 'claude-sonnet-5-5');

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
