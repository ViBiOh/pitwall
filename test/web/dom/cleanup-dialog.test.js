import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, focused, installDom, one, pause } from './dom.js';

installDom();
const { createCleanupDialog } = await import('../../../src/web/js/ui/cleanup-dialog.js');

/** @typedef {import('../../../src/protocol.js').CleanupBody} CleanupBody */

const CAP = 1000;

/** @type {ReturnType<typeof createCleanupDialog>} */
let dialog;
/** @type {CleanupBody[]} */
let previews;
/** @type {CleanupBody[]} */
let runs;
let cancelled = 0;
/** @type {(body: CleanupBody) => Promise<{count: number}|{error: string}>} */
let counter;
/** @type {string|null} */
let complaint;

const form = () => one(dialog.el, 'form');
const scope = () => one(dialog.el, '#cleanup-scope');
const age = () => one(dialog.el, '#cleanup-age');
const radios = () => all(dialog.el, 'input[name="cleanup-action"]');
const archiveRadio = () => radios()[0];
const deleteRadio = () => radios()[1];
const include = () => one(dialog.el, 'input[name="include-archived"]');
const typing = () => one(dialog.el, 'input[name="confirmation"]');
const count = () => one(dialog.el, '.cleanup-count');
const confirm = () => one(dialog.el, 'button[type="submit"]');
const cancelButton = () =>
  all(dialog.el, 'button').find((button) => button.textContent === 'Cancel');

/** @param {string} value */
function pickAge(value) {
  age().value = value;
  age().dispatchEvent(fakeEvent('change'));
}

function chooseDelete() {
  deleteRadio().checked = true;
  deleteRadio().dispatchEvent(fakeEvent('change'));
}

/** @param {string} text */
function type(text) {
  typing().value = text;
  typing().dispatchEvent(fakeEvent('input'));
}

/** @param {string|null} cwd */
async function open(cwd) {
  dialog.update({ kind: 'cleanup', cwd }, CAP);
  await pause();
}

beforeEach(() => {
  installDom();
  previews = [];
  runs = [];
  cancelled = 0;
  complaint = null;
  counter = async () => ({ count: 12 });
  dialog = createCleanupDialog({
    onCancel: () => {
      cancelled += 1;
    },
    onPreview: async (body) => {
      previews.push(body);
      return counter(body);
    },
    onRun: async (body) => {
      runs.push(body);
      return complaint;
    },
  });
});

describe('clean up dialog', () => {
  it('stays hidden unless a clean up dialog is open', async () => {
    assert.equal(dialog.el.hidden, true);
    dialog.update({ kind: 'delete', id: 's', title: 'x', cwd: '/work' }, CAP);
    assert.equal(dialog.el.hidden, true);
    await open(null);
    assert.equal(dialog.el.hidden, false);
  });

  it('starts on archiving the sessions of the project it was opened for', async () => {
    await open('/work/app');
    assert.equal(scope().value, 'project');
    assert.equal(age().value, '30');
    assert.equal(archiveRadio().checked, true);
    assert.equal(deleteRadio().checked, false);
    assert.deepEqual(
      all(scope(), 'option').map((option) => option.textContent),
      ['This project (app)', 'All projects'],
    );
    assert.deepEqual(
      all(age(), 'option').map((option) => option.textContent),
      ['Older than 1 day', 'Older than 7 days', 'Older than 30 days', 'Everything'],
    );
    assert.equal(focused(), scope());
  });

  it('counts with a dry run before anything is changed', async () => {
    await open('/work/app');
    assert.deepEqual(previews, [
      { action: 'archive', olderThanDays: 30, cwd: '/work/app', dryRun: true },
    ]);
    assert.deepEqual(runs, []);
    assert.equal(count().textContent, '12 sessions will be archived');
    assert.equal(confirm().textContent, 'Archive 12 sessions');
    assert.equal(confirm().disabled, false);
    assert.equal(confirm().className, 'primary');
  });

  it('offers every project only when no project was given', async () => {
    await open(null);
    assert.equal(scope().disabled, true);
    assert.deepEqual(
      all(scope(), 'option').map((option) => option.textContent),
      ['All projects'],
    );
    assert.equal(focused(), age());
    assert.deepEqual(previews, [{ action: 'archive', olderThanDays: 30, dryRun: true }]);
  });

  it('shows no count and keeps the button off while counting', () => {
    counter = () => new Promise(() => {});
    dialog.update({ kind: 'cleanup', cwd: null }, CAP);
    assert.equal(count().textContent, 'Counting sessions…');
    assert.equal(confirm().disabled, true);
  });

  /** @type {Record<string, [string, number]>} */
  const ages = {
    'one day': ['1', 1],
    'a week': ['7', 7],
    'a month': ['30', 30],
    everything: ['0', 0],
  };
  for (const [name, [value, days]] of Object.entries(ages)) {
    it(`counts again when the age is ${name}`, async () => {
      await open(null);
      pickAge(value);
      await pause();
      assert.deepEqual(previews.at(-1), { action: 'archive', olderThanDays: days, dryRun: true });
    });
  }

  it('counts again when the scope widens to every project', async () => {
    await open('/work/app');
    scope().value = 'all';
    scope().dispatchEvent(fakeEvent('change'));
    await pause();
    assert.deepEqual(previews.at(-1), { action: 'archive', olderThanDays: 30, dryRun: true });
  });

  it('archives without asking for typing', async () => {
    await open('/work/app');
    assert.equal(typing().disabled, true);
    assert.equal(one(dialog.el, '.check-row').hidden, true);
    confirm().click();
    await pause();
    assert.deepEqual(runs, [{ action: 'archive', olderThanDays: 30, cwd: '/work/app' }]);
  });

  describe('deleting', () => {
    beforeEach(async () => {
      await open('/work/app');
      chooseDelete();
      await pause();
    });

    it('turns the button red and names the count', () => {
      assert.equal(confirm().className, 'danger');
      assert.equal(confirm().textContent, 'Delete 12 sessions');
      assert.equal(count().textContent, '12 sessions will be deleted permanently');
      assert.equal(previews.at(-1)?.action, 'delete');
    });

    it('offers to include archived sessions, only for delete', () => {
      assert.equal(include().disabled, false);
      assert.equal(one(dialog.el, '.check-row').hidden, false);
      archiveRadio().checked = true;
      archiveRadio().dispatchEvent(fakeEvent('change'));
      assert.equal(one(dialog.el, '.check-row').hidden, true);
    });

    it('counts archived sessions too when asked', async () => {
      include().checked = true;
      include().dispatchEvent(fakeEvent('change'));
      await pause();
      assert.deepEqual(previews.at(-1), {
        action: 'delete',
        olderThanDays: 30,
        cwd: '/work/app',
        includeArchived: true,
        dryRun: true,
      });
    });

    it('asks for the count or the word and blocks the button until typed', () => {
      assert.equal(typing().disabled, false);
      assert.equal(typing().parentNode.hidden, false);
      assert.equal(typing().parentNode.textContent, 'Type 12 or delete to confirm');
      assert.equal(confirm().disabled, true);
    });

    it('leaves the live count alone while the confirmation is typed', () => {
      const written = count().firstChild;
      type('1');
      type('12');
      assert.equal(count().firstChild, written);
    });

    it('asks for nothing again once the dialog goes back to archiving', () => {
      archiveRadio().checked = true;
      archiveRadio().dispatchEvent(fakeEvent('change'));
      assert.equal(typing().parentNode.hidden, true);
      assert.equal(typing().disabled, true);
    });

    it('deletes nothing without the typed confirmation', async () => {
      confirm().click();
      form().dispatchEvent(fakeEvent('submit'));
      type('11');
      form().dispatchEvent(fakeEvent('submit'));
      await pause();
      assert.deepEqual(runs, []);
      assert.equal(confirm().disabled, true);
    });

    /** @type {Record<string, string>} */
    const accepted = { 'the count': '12', 'the word': 'delete', 'the word in capitals': 'Delete' };
    for (const [name, text] of Object.entries(accepted)) {
      it(`deletes once ${name} is typed`, async () => {
        type(text);
        assert.equal(confirm().disabled, false);
        confirm().click();
        await pause();
        assert.deepEqual(runs, [{ action: 'delete', olderThanDays: 30, cwd: '/work/app' }]);
      });
    }

    it('clears what was typed when the count may have changed', async () => {
      type('delete');
      pickAge('7');
      await pause();
      assert.equal(typing().value, '');
      assert.equal(confirm().disabled, true);
    });
  });

  it('says so when nothing matches and keeps the button off', async () => {
    counter = async () => ({ count: 0 });
    await open(null);
    assert.equal(count().textContent, 'No sessions match');
    assert.equal(confirm().disabled, true);
    form().dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.deepEqual(runs, []);
  });

  it('shows why a count failed and keeps the button off', async () => {
    counter = async () => ({ error: 'Cannot reach the server' });
    await open(null);
    assert.equal(count().textContent, 'Cannot reach the server');
    assert.equal(count().className, 'cleanup-count is-error');
    assert.equal(confirm().disabled, true);
  });

  it('says there may be more when the count reaches what one call can handle', async () => {
    counter = async () => ({ count: CAP });
    await open(null);
    assert.equal(count().textContent, '1000+ sessions will be archived');
    assert.equal(confirm().textContent, 'Archive 1000+ sessions');
  });

  it('ignores a count that arrives after a newer one was asked for', async () => {
    /** @type {((value: {count: number}) => void)[]} */
    const pending = [];
    counter = () => new Promise((resolve) => pending.push(resolve));
    dialog.update({ kind: 'cleanup', cwd: null }, CAP);
    pickAge('7');
    pending[1]({ count: 3 });
    await pause();
    pending[0]({ count: 99 });
    await pause();
    assert.equal(count().textContent, '3 sessions will be archived');
  });

  it('ignores a count that arrives after the dialog closed', async () => {
    /** @type {((value: {count: number}) => void)[]} */
    const pending = [];
    counter = () => new Promise((resolve) => pending.push(resolve));
    dialog.update({ kind: 'cleanup', cwd: null }, CAP);
    dialog.update(null, CAP);
    pending[0]({ count: 5 });
    await pause();
    assert.equal(count().textContent, 'Counting sessions…');
  });

  it('shows the server complaint and stays open', async () => {
    complaint = 'Cannot reach the server';
    await open(null);
    confirm().click();
    await pause();
    const error = one(dialog.el, '.dialog-error');
    assert.equal(error.hidden, false);
    assert.equal(error.textContent, 'Cannot reach the server');
    assert.equal(dialog.el.hidden, false);
    assert.equal(confirm().disabled, false);
  });

  it('runs once even if the form is submitted twice quickly', async () => {
    await open(null);
    confirm().click();
    form().dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.equal(runs.length, 1);
  });

  it('cancels from the button, the close icon and the backdrop without changing anything', async () => {
    await open(null);
    cancelButton().click();
    one(dialog.el, 'button[aria-label="Close"]').click();
    dialog.el.dispatchEvent(fakeEvent('pointerdown', { target: dialog.el }));
    dialog.el.dispatchEvent(fakeEvent('click', { target: dialog.el }));
    assert.equal(cancelled, 3);
    assert.deepEqual(runs, []);
  });

  it('stays open when a text selection is dragged out of the dialog onto the backdrop', async () => {
    await open(null);
    form().dispatchEvent(fakeEvent('pointerdown', { target: form() }));
    dialog.el.dispatchEvent(fakeEvent('click', { target: dialog.el }));
    assert.equal(cancelled, 0);
  });

  it('keeps Tab inside the dialog', async () => {
    await open('/work/app');
    cancelButton().focus();
    confirm().focus();
    form().dispatchEvent(fakeEvent('keydown', { key: 'Tab', shiftKey: false }));
    assert.equal(focused(), one(dialog.el, 'button[aria-label="Close"]'));
    form().dispatchEvent(fakeEvent('keydown', { key: 'Tab', shiftKey: true }));
    assert.equal(focused(), confirm());
  });

  it('starts afresh each time it opens', async () => {
    await open('/work/app');
    chooseDelete();
    pickAge('0');
    await pause();
    dialog.update(null, CAP);
    await open('/work/other');
    assert.equal(age().value, '30');
    assert.equal(archiveRadio().checked, true);
    assert.equal(typing().value, '');
    assert.deepEqual(previews.at(-1), {
      action: 'archive',
      olderThanDays: 30,
      cwd: '/work/other',
      dryRun: true,
    });
  });

  it('gives focus back to what opened it', async () => {
    const opener = document.createElement('button');
    opener.focus();
    await open(null);
    dialog.update(null, CAP);
    assert.equal(focused(), opener);
  });
});
