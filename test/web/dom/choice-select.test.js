import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, installDom } from './dom.js';

installDom();
const { createChoiceSelect } = await import('../../../src/web/js/ui/choice-select.js');

/** @typedef {import('../../../src/web/js/lib/models.js').Choice} Choice */

/** @type {Choice[]} */
const CHOICES = [
  { value: 'opus', label: 'Opus ★', title: 'Opus ★, the default model' },
  { value: 'sonnet', label: 'Sonnet', title: 'Sonnet: Fast' },
];

/** @type {string[]} */
let changes;
/** @type {((value: string|null) => void)|null} */
let answer;
/** @type {ReturnType<typeof createChoiceSelect>} */
let choiceSelect;

const select = () => /** @type {any} */ (choiceSelect.el);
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
  choiceSelect = createChoiceSelect({
    name: 'Model',
    className: 'model-select',
    onChange: (value) => {
      changes.push(value);
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  });
});

describe('choice select', () => {
  /** @type {Record<string, {reported: string, options: string[], labels: string[], title: string}>} */
  const shown = {
    'a value of the choices': {
      reported: 'sonnet',
      options: ['opus', 'sonnet'],
      labels: ['Opus ★', 'Sonnet'],
      title: 'Sonnet: Fast',
    },
    'a value no choice is, kept as its own option': {
      reported: 'claude-other',
      options: ['claude-other', 'opus', 'sonnet'],
      labels: ['claude-other', 'Opus ★', 'Sonnet'],
      title: 'Model: claude-other',
    },
  };
  for (const [name, { reported, options, labels, title }] of Object.entries(shown)) {
    it(`shows ${name}`, () => {
      choiceSelect.update(CHOICES, reported);
      assert.deepEqual(
        [
          select().value,
          values(),
          all(select(), 'option').map((option) => option.textContent),
          select().title,
          select().getAttribute('aria-label'),
        ],
        [reported, options, labels, title, 'Model'],
      );
    });
  }

  it('keeps the pick on screen until the server reports it', async () => {
    choiceSelect.update(CHOICES, 'opus');
    pick('sonnet');
    choiceSelect.update(CHOICES, 'opus');
    assert.equal(select().value, 'sonnet');
    answer?.('sonnet');
    await settle();
    choiceSelect.update(CHOICES, 'sonnet');
    assert.deepEqual([select().value, changes], ['sonnet', ['sonnet']]);
  });

  it('goes back to the reported value when the change fails', async () => {
    choiceSelect.update(CHOICES, 'opus');
    pick('sonnet');
    answer?.(null);
    await settle();
    assert.equal(select().value, 'opus');
  });

  it('follows a change the server reports for another reason', () => {
    choiceSelect.update(CHOICES, 'opus');
    pick('sonnet');
    choiceSelect.update(CHOICES, 'claude-other');
    assert.equal(select().value, 'claude-other');
  });

  it('applies only the reply of the latest pick, whatever order they arrive in', async () => {
    /** @type {((value: string|null) => void)[]} */
    const replies = [];
    choiceSelect = createChoiceSelect({
      name: 'Model',
      className: 'model-select',
      onChange: () => new Promise((resolve) => replies.push(resolve)),
    });
    choiceSelect.update(CHOICES, 'opus');
    pick('sonnet');
    pick('opus');
    pick('sonnet');
    replies[2]('sonnet');
    replies[1]('opus');
    await settle();
    assert.equal(select().value, 'sonnet');
    replies[0](null);
    await settle();
    assert.equal(select().value, 'sonnet');
  });
});
