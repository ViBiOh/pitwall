import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, focused, installDom, one, pause } from './dom.js';

installDom();
const { createDeleteDialog } = await import('../../../src/web/js/ui/delete-dialog.js');

/** @typedef {import('../../../src/web/js/lib/store.js').Dialog} Dialog */

/** @type {Dialog} */
const DIALOG = { kind: 'delete', id: 's-1', title: 'Fix the flaky test', cwd: '/work/app' };

/** @type {ReturnType<typeof createDeleteDialog>} */
let dialog;
/** @type {string[]} */
let deleted;
let cancelled = 0;
let fallbacks = 0;
/** @type {{recent: boolean, message: string}|null} */
let complaint;
/** @type {(() => void)|null} */
let release;

const buttons = () => all(dialog.el, 'button');
const cancelButton = () => buttons()[0];
const deleteButton = () => buttons()[1];
const form = () => one(dialog.el, 'form');

/** @param {string} key @param {boolean} [shiftKey] */
const press = (key, shiftKey = false) =>
  form().dispatchEvent(fakeEvent('keydown', { key, shiftKey }));

beforeEach(() => {
  installDom();
  deleted = [];
  cancelled = 0;
  fallbacks = 0;
  complaint = null;
  release = null;
  dialog = createDeleteDialog({
    onCancel: () => {
      cancelled += 1;
    },
    fallbackFocus: () => {
      fallbacks += 1;
    },
    onConfirm: async (sessionId, force) => {
      deleted.push(force ? `${sessionId} (forced)` : sessionId);
      if (release === null) {
        return complaint;
      }
      await new Promise((resolve) => {
        release = () => resolve(undefined);
      });
      return complaint;
    },
  });
  dialog.update(DIALOG);
});

describe('delete confirmation', () => {
  it('stays hidden unless a delete dialog is open', () => {
    dialog.update(null);
    assert.equal(dialog.el.hidden, true);
    dialog.update({ kind: 'cleanup', cwd: null });
    assert.equal(dialog.el.hidden, true);
    dialog.update(DIALOG);
    assert.equal(dialog.el.hidden, false);
  });

  it('names the session and its project and warns that this is permanent', () => {
    assert.equal(one(dialog.el, '.confirm-title').textContent, 'Fix the flaky test');
    assert.equal(one(dialog.el, '.confirm-project').textContent, '/work/app');
    assert.equal(
      one(dialog.el, '.confirm-warning').textContent,
      "This permanently removes the transcript from ~/.claude/projects. It also disappears from claude --resume. This can't be undone.",
    );
  });

  it('offers Cancel first, with focus, and a red Delete', () => {
    assert.deepEqual(
      buttons().map((button) => button.textContent),
      ['Cancel', 'Delete'],
    );
    assert.equal(focused(), cancelButton());
    assert.equal(deleteButton().className, 'danger');
  });

  it('is announced as an alert dialog described by the warning', () => {
    assert.equal(form().getAttribute('role'), 'alertdialog');
    assert.equal(form().getAttribute('aria-modal'), 'true');
    assert.equal(
      one(dialog.el, '#delete-warning').textContent.startsWith('This permanently'),
      true,
    );
  });

  it('deletes nothing until Delete is pressed', async () => {
    press('Tab');
    press('ArrowDown');
    cancelButton().click();
    dialog.el.dispatchEvent(fakeEvent('pointerdown', { target: dialog.el }));
    dialog.el.dispatchEvent(fakeEvent('click', { target: dialog.el }));
    await pause();
    assert.deepEqual(deleted, []);
    assert.equal(cancelled, 2);
  });

  it('does not delete when Enter lands on the focused Cancel', async () => {
    cancelButton().click();
    await pause();
    assert.deepEqual(deleted, []);
    assert.equal(cancelled, 1);
  });

  it('deletes the session on Delete', async () => {
    deleteButton().click();
    await pause();
    assert.deepEqual(deleted, ['s-1']);
  });

  it('ignores a second Delete while the first is in flight', async () => {
    release = () => {};
    deleteButton().click();
    await pause();
    assert.equal(deleteButton().disabled, true);
    assert.equal(form().getAttribute('aria-busy'), 'true');
    form().dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.deepEqual(deleted, ['s-1']);
    release?.();
    await pause();
    assert.equal(deleteButton().disabled, false);
    assert.equal(form().getAttribute('aria-busy'), null);
  });

  it('shows the server complaint, keeps the dialog and puts focus back on Cancel', async () => {
    complaint = { recent: false, message: 'Close it first' };
    deleteButton().focus();
    deleteButton().click();
    await pause();
    const error = one(dialog.el, '.dialog-error');
    assert.equal(error.hidden, false);
    assert.equal(error.textContent, 'Close it first');
    assert.equal(dialog.el.hidden, false);
    assert.equal(focused(), cancelButton());
  });

  it('forgets an old complaint when it opens again', async () => {
    complaint = { recent: false, message: 'Close it first' };
    deleteButton().click();
    await pause();
    dialog.update(null);
    dialog.update({ ...DIALOG, id: 's-2' });
    assert.equal(one(dialog.el, '.dialog-error').hidden, true);
    complaint = null;
    deleteButton().click();
    await pause();
    assert.deepEqual(deleted, ['s-1', 's-2']);
  });

  it('keeps Tab inside the dialog', () => {
    deleteButton().focus();
    press('Tab');
    assert.equal(focused(), cancelButton());
    press('Tab', true);
    assert.equal(focused(), deleteButton());
  });

  it('gives focus back to what opened it', () => {
    dialog.update(null);
    const opener = document.createElement('button');
    opener.focus();
    dialog.update(DIALOG);
    assert.equal(focused(), cancelButton());
    dialog.update(null);
    assert.equal(focused(), opener);
  });

  it('stays open when a press that began inside the dialog ends on the backdrop', () => {
    form().dispatchEvent(fakeEvent('pointerdown', { target: form() }));
    dialog.el.dispatchEvent(fakeEvent('click', { target: dialog.el }));
    assert.equal(cancelled, 0);
  });

  it('stays open when a click on the backdrop has no press of its own', () => {
    dialog.el.dispatchEvent(fakeEvent('click', { target: dialog.el }));
    assert.equal(cancelled, 0);
  });

  describe('a session that was active in the last two minutes', () => {
    beforeEach(async () => {
      complaint = {
        recent: true,
        message: 'This session was active in the last 2 minutes, maybe in a terminal.',
      };
      deleteButton().click();
      await pause();
    });

    it('explains and offers Delete anyway', () => {
      assert.equal(
        one(dialog.el, '.dialog-error').textContent,
        'This session was active in the last 2 minutes, maybe in a terminal.',
      );
      assert.equal(deleteButton().textContent, 'Delete anyway');
    });

    it('forces the next attempt and only that one', async () => {
      complaint = null;
      deleteButton().click();
      await pause();
      assert.deepEqual(deleted, ['s-1', 's-1 (forced)']);
    });

    it('asks again from the start when it reopens', () => {
      dialog.update(null);
      dialog.update(DIALOG);
      assert.equal(deleteButton().textContent, 'Delete');
    });
  });

  it('ignores the answer of a delete asked for a session that is no longer on screen', async () => {
    release = () => {};
    deleteButton().click();
    await pause();
    const answerFirst = /** @type {() => void} */ (release);
    complaint = { recent: true, message: 'Active a moment ago' };
    dialog.update(null);
    dialog.update({ ...DIALOG, id: 's-2' });
    answerFirst();
    await pause();
    assert.deepEqual(
      [deleteButton().textContent, one(dialog.el, '.dialog-error').hidden],
      ['Delete', true],
    );
  });

  it('hands focus to a stable element when what opened it is gone', () => {
    dialog.update(null);
    const container = document.createElement('div');
    const opener = document.createElement('button');
    container.appendChild(opener);
    opener.focus();
    dialog.update(DIALOG);
    opener.remove();
    dialog.update(null);
    assert.equal(fallbacks, 1);
  });
});
