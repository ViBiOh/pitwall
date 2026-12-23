import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PI_DIALOG_MAX_OPTIONS } from '../../src/server/constants.js';
import { dialogQuestion, dialogResponse } from '../../src/server/pi-dialogs.js';

test('a dialog becomes a question card, or none when the card could not show it', () => {
  const many = Array.from({ length: PI_DIALOG_MAX_OPTIONS + 1 }, (_value, i) => `option ${i}`);
  /** @type {Record<string, [Record<string, unknown>, string[] | null]>} */
  const cases = {
    select: [{ method: 'select', title: 'Pick', options: ['a', 'b'] }, ['a', 'b']],
    'select with the most options': [
      { method: 'select', title: 'Pick', options: many.slice(0, PI_DIALOG_MAX_OPTIONS) },
      many.slice(0, PI_DIALOG_MAX_OPTIONS),
    ],
    'select with too many options': [{ method: 'select', title: 'Pick', options: many }, null],
    'select without options': [{ method: 'select', title: 'Pick', options: [] }, null],
    'select with options that are no text': [
      { method: 'select', title: 'Pick', options: [1, {}] },
      null,
    ],
    confirm: [{ method: 'confirm', title: 'Sure?', message: 'Really' }, ['Yes', 'No']],
    input: [{ method: 'input', title: 'Name' }, []],
    editor: [{ method: 'editor', title: 'Edit', prefill: 'text' }, []],
    'a method that is no dialog': [{ method: 'notify', title: 'Hi' }, null],
  };
  for (const [name, [request, options]] of Object.entries(cases)) {
    const dialog = dialogQuestion(request);
    assert.deepEqual(dialog?.options ?? null, options, name);
  }
});

test('a dialog card carries the details of its kind', () => {
  const confirm = dialogQuestion({ method: 'confirm', title: 'Sure?', message: 'Really' });
  assert.deepEqual(confirm?.questions[0], {
    question: 'Sure?',
    detail: 'Really',
    options: [{ label: 'Yes' }, { label: 'No' }],
    freeText: false,
  });
  const editor = dialogQuestion({ method: 'editor', title: '', prefill: 'text' });
  assert.deepEqual(editor?.questions[0], {
    question: 'A pi extension asks',
    options: [],
    multiline: true,
    prefill: 'text',
  });
  assert.equal(editor?.label, 'pi extension');
});

test('an answer goes back as the kind of dialog takes it, and an answer outside the options cancels', () => {
  const select = { method: 'select', title: 'Pick', options: ['a', 'b'] };
  const confirm = { method: 'confirm', title: 'Sure?' };
  const input = { method: 'input', title: 'Name' };
  /** @type {Record<string, [Record<string, unknown>, Record<string, string> | null, Record<string, unknown>]>} */
  const cases = {
    'a listed option': [select, { q: 'a' }, { value: 'a' }],
    'an option that was not offered': [select, { q: 'c' }, { cancelled: true }],
    'yes to a confirm': [confirm, { q: 'Yes' }, { confirmed: true }],
    'no to a confirm': [confirm, { q: 'No' }, { confirmed: false }],
    'a text to a confirm': [confirm, { q: 'maybe' }, { cancelled: true }],
    'a free text': [input, { q: 'anything' }, { value: 'anything' }],
    'no answers': [input, null, { cancelled: true }],
    'an empty answer list': [input, {}, { cancelled: true }],
  };
  for (const [name, [request, answers, expected]] of Object.entries(cases)) {
    const dialog = /** @type {NonNullable<ReturnType<typeof dialogQuestion>>} */ (
      dialogQuestion(request)
    );
    assert.deepEqual(dialogResponse(request, dialog, answers), expected, name);
  }
});
