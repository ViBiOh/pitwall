import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, installDom } from './dom.js';

installDom();
const { createModelSelect } = await import('../../../src/web/js/ui/model-select.js');

/** @typedef {import('../../../src/protocol.js').ModelOption} ModelOption */

/** @type {ModelOption[]} */
const MODELS = [
  {
    value: 'default',
    resolved: 'claude-opus-5-5',
    name: 'Default (recommended)',
    description: 'Opus 5.5',
  },
  { value: 'opus', resolved: 'claude-opus-5-5', name: 'Opus', description: '' },
  { value: 'sonnet', resolved: 'claude-sonnet-5-5', name: 'Sonnet', description: 'Fast' },
];

/** @type {string[]} */
let changes;
/** @type {((value: string|null) => void)|null} */
let answer;
/** @type {ReturnType<typeof createModelSelect>} */
let modelSelect;

const select = () => /** @type {any} */ (modelSelect.el);
const values = () => all(select(), 'option').map((option) => option.value);

/** @param {string} value */
function pick(value) {
  select().value = value;
  select().dispatchEvent(fakeEvent('change'));
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  installDom();
  changes = [];
  answer = null;
  modelSelect = createModelSelect({
    onChange: (model) => {
      changes.push(model);
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  });
});

describe('model select', () => {
  /** @type {Record<string, {model: string, value: string, options: string[], title: string}>} */
  const shown = {
    'an alias the list offers': {
      model: 'sonnet',
      value: 'sonnet',
      options: ['opus', 'sonnet'],
      title: 'Sonnet: Fast',
    },
    'the model id init reports, shown as the alias standing for it': {
      model: 'claude-opus-5-5',
      value: 'opus',
      options: ['opus', 'sonnet'],
      title: 'Opus ★, the default model',
    },
    'the default, shown as the alias of the same model': {
      model: 'default',
      value: 'opus',
      options: ['opus', 'sonnet'],
      title: 'Opus ★, the default model',
    },
    'a model the list does not know, kept as its own option': {
      model: 'claude-other',
      value: 'claude-other',
      options: ['claude-other', 'opus', 'sonnet'],
      title: 'Model: claude-other',
    },
  };
  for (const [name, { model, value, options, title }] of Object.entries(shown)) {
    it(`shows ${name}`, () => {
      modelSelect.update(MODELS, model);
      assert.deepEqual([select().value, values(), select().title], [value, options, title]);
    });
  }

  /** @type {Record<string, {models: ModelOption[], labels: string[]}>} */
  const labels = {
    'the alias of the default model marked, in place of the default': {
      models: MODELS,
      labels: ['Opus ★', 'Sonnet'],
    },
    'the default named by its model id without such an alias': {
      models: [MODELS[0], MODELS[2]],
      labels: ['claude-opus-5-5 ★', 'Sonnet'],
    },
    'the default kept as named when its model is unknown': {
      models: [
        { ...MODELS[0], resolved: null },
        { ...MODELS[1], resolved: null },
      ],
      labels: ['Default ★', 'Opus'],
    },
  };
  for (const [name, { models, labels: want }] of Object.entries(labels)) {
    it(`labels ${name}, without the recommended mark`, () => {
      modelSelect.update(models, 'default');
      assert.deepEqual(
        all(select(), 'option').map((option) => option.textContent),
        want,
      );
    });
  }

  it('keeps the pick on screen until the server reports it', async () => {
    modelSelect.update(MODELS, 'default');
    pick('sonnet');
    modelSelect.update(MODELS, 'default');
    assert.equal(select().value, 'sonnet');
    answer?.('sonnet');
    await settle();
    modelSelect.update(MODELS, 'sonnet');
    assert.deepEqual([select().value, changes], ['sonnet', ['sonnet']]);
  });

  it('goes back to the reported model when the change fails', async () => {
    modelSelect.update(MODELS, 'default');
    pick('sonnet');
    answer?.(null);
    await settle();
    assert.equal(select().value, 'opus');
  });

  it('follows a change the server reports for another reason', () => {
    modelSelect.update(MODELS, 'default');
    pick('sonnet');
    modelSelect.update(MODELS, 'claude-other');
    assert.equal(select().value, 'claude-other');
  });
});
