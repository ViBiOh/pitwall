import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DELETE_WARNING,
  agePresets,
  canConfirm,
  cleanupBody,
  confirmLabel,
  initialForm,
  needsTyping,
  previewText,
  resultText,
  typingPrompt,
} from '../../src/web/js/lib/cleanup.js';

/** @typedef {import('../../src/web/js/lib/cleanup.js').CleanupForm} CleanupForm */
/** @typedef {import('../../src/web/js/lib/cleanup.js').Preview} Preview */

/** @type {CleanupForm} */
const FORM = { scope: 'all', days: 7, action: 'archive', includeArchived: false };
/** @param {number} count @returns {Preview} */
const ready = (count) => ({ status: 'ready', count });
const CAP = 1000;
const LOADING = /** @type {Preview} */ ({ status: 'loading' });
const FAILED = /** @type {Preview} */ ({ status: 'error', message: 'Cannot reach the server' });

describe('agePresets', () => {
  it('offers 1, 7 and 30 days, then everything', () => {
    assert.deepEqual(agePresets(), [
      { days: 1, label: 'Older than 1 day' },
      { days: 7, label: 'Older than 7 days' },
      { days: 30, label: 'Older than 30 days' },
      { days: 0, label: 'Everything' },
    ]);
  });
});

describe('initialForm', () => {
  /** @type {Record<string, [string|null, CleanupForm]>} */
  const cases = {
    'a project starts scoped to it, archiving the oldest sessions': [
      '/work/a',
      { scope: 'project', days: 30, action: 'archive', includeArchived: false },
    ],
    'no project means every project': [
      null,
      { scope: 'all', days: 30, action: 'archive', includeArchived: false },
    ],
  };
  for (const [name, [cwd, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(initialForm(cwd), want));
  }
});

describe('cleanupBody', () => {
  /** @type {Record<string, {form: Partial<CleanupForm>, cwd: string|null, dryRun: boolean, want: object}>} */
  const cases = {
    'all projects leaves cwd out': {
      form: {},
      cwd: '/work/a',
      dryRun: false,
      want: { action: 'archive', olderThanDays: 7 },
    },
    'this project sends its directory': {
      form: { scope: 'project' },
      cwd: '/work/a',
      dryRun: false,
      want: { action: 'archive', olderThanDays: 7, cwd: '/work/a' },
    },
    'this project without a directory sends none': {
      form: { scope: 'project' },
      cwd: null,
      dryRun: false,
      want: { action: 'archive', olderThanDays: 7 },
    },
    'a dry run is marked': {
      form: {},
      cwd: null,
      dryRun: true,
      want: { action: 'archive', olderThanDays: 7, dryRun: true },
    },
    'everything is zero days': {
      form: { days: 0 },
      cwd: null,
      dryRun: false,
      want: { action: 'archive', olderThanDays: 0 },
    },
    'delete includes archived only when asked': {
      form: { action: 'delete', includeArchived: true },
      cwd: null,
      dryRun: false,
      want: { action: 'delete', olderThanDays: 7, includeArchived: true },
    },
    'delete without the checkbox leaves it out': {
      form: { action: 'delete' },
      cwd: null,
      dryRun: false,
      want: { action: 'delete', olderThanDays: 7 },
    },
    'archive ignores a checkbox left over from delete': {
      form: { action: 'archive', includeArchived: true },
      cwd: null,
      dryRun: false,
      want: { action: 'archive', olderThanDays: 7 },
    },
  };
  for (const [name, { form, cwd, dryRun, want }] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(cleanupBody({ ...FORM, ...form }, cwd, dryRun), want));
  }
});

describe('previewText', () => {
  /** @type {Record<string, [Preview, 'archive'|'delete', string]>} */
  const cases = {
    counting: [LOADING, 'archive', 'Counting sessions…'],
    'failure shows the reason': [FAILED, 'archive', 'Cannot reach the server'],
    'nothing to do': [ready(0), 'delete', 'No sessions match'],
    'one session archived': [ready(1), 'archive', '1 session will be archived'],
    'many sessions archived': [ready(12), 'archive', '12 sessions will be archived'],
    'many sessions deleted': [ready(12), 'delete', '12 sessions will be deleted permanently'],
    'just under what one call handles': [ready(999), 'archive', '999 sessions will be archived'],
    'what one call handles may be only part': [
      ready(CAP),
      'archive',
      '1000+ sessions will be archived',
    ],
  };
  for (const [name, [preview, action, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(previewText(preview, action, CAP), want));
  }
});

describe('confirmLabel', () => {
  /** @type {Record<string, [Preview, 'archive'|'delete', string]>} */
  const cases = {
    'names the action and the count': [ready(12), 'archive', 'Archive 12 sessions'],
    'one session is singular': [ready(1), 'delete', 'Delete 1 session'],
    'no count while counting': [LOADING, 'delete', 'Delete'],
    'no count after a failure': [FAILED, 'archive', 'Archive'],
    'no count when nothing matches': [ready(0), 'archive', 'Archive'],
    'a capped count says there may be more': [ready(CAP), 'delete', 'Delete 1000+ sessions'],
  };
  for (const [name, [preview, action, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(confirmLabel(preview, action, CAP), want));
  }
});

describe('typed confirmation of a delete', () => {
  /** @type {Record<string, [string, boolean]>} */
  const cases = {
    'the count': ['12', true],
    'the count with spaces': [' 12 ', true],
    'the word': ['delete', true],
    'the word in capitals': ['DELETE', true],
    'another count': ['11', false],
    'a prefix of the word': ['del', false],
    nothing: ['', false],
    'the count inside a sentence': ['delete 12', false],
  };
  for (const [name, [typed, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(canConfirm({ preview: ready(12), action: 'delete', typed }), want));
  }
});

describe('canConfirm and needsTyping', () => {
  /** @type {Record<string, {preview: Preview, action: 'archive'|'delete', typed: string, confirm: boolean, typing: boolean}>} */
  const cases = {
    'archive needs no typing': {
      preview: ready(3),
      action: 'archive',
      typed: '',
      confirm: true,
      typing: false,
    },
    'delete waits for the typed confirmation': {
      preview: ready(3),
      action: 'delete',
      typed: '',
      confirm: false,
      typing: true,
    },
    'delete with the wrong count stays blocked': {
      preview: ready(3),
      action: 'delete',
      typed: '4',
      confirm: false,
      typing: true,
    },
    'delete with the count goes': {
      preview: ready(3),
      action: 'delete',
      typed: '3',
      confirm: true,
      typing: true,
    },
    'delete with the word goes': {
      preview: ready(3),
      action: 'delete',
      typed: 'delete',
      confirm: true,
      typing: true,
    },
    'nothing to do blocks both actions': {
      preview: ready(0),
      action: 'archive',
      typed: '',
      confirm: false,
      typing: false,
    },
    'counting blocks the button': {
      preview: LOADING,
      action: 'archive',
      typed: '',
      confirm: false,
      typing: false,
    },
    'a failed count blocks the button even with the word typed': {
      preview: FAILED,
      action: 'delete',
      typed: 'delete',
      confirm: false,
      typing: false,
    },
  };
  for (const [name, { preview, action, typed, confirm, typing }] of Object.entries(cases)) {
    it(name, () => {
      assert.equal(canConfirm({ preview, action, typed }), confirm);
      assert.equal(needsTyping(preview, action), typing);
    });
  }
});

describe('texts', () => {
  it('asks for the count or the word', () => {
    assert.equal(typingPrompt(12), 'Type 12 or delete to confirm');
  });

  /** @type {Record<string, ['archive'|'delete', number, string]>} */
  const results = {
    archived: ['archive', 12, 'Archived 12 sessions'],
    'deleted one': ['delete', 1, 'Deleted 1 session'],
    'nothing matched': ['delete', 0, 'No sessions matched'],
    'just under the cap': ['archive', 999, 'Archived 999 sessions'],
    'at the cap': ['archive', CAP, 'Archived 1000 sessions. There may be more, run Clean up again'],
  };
  for (const [name, [action, count, want]] of Object.entries(results)) {
    it(`reports the result: ${name}`, () => assert.equal(resultText(action, count, CAP), want));
  }

  it('warns about the permanent removal in full', () => {
    assert.equal(
      DELETE_WARNING,
      "This permanently removes the transcript from the host, so the session can no longer be resumed in a terminal either. This can't be undone.",
    );
  });
});
