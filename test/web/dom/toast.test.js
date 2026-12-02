import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, installDom, one } from './dom.js';

installDom();
const { createToast } = await import('../../../src/web/js/ui/toast.js');

/** @type {ReturnType<typeof createToast>} */
let toast;
/** @type {string[]} */
let undone;
/** @type {string[]} */
let forced;

beforeEach(() => {
  installDom();
  undone = [];
  forced = [];
  toast = createToast({
    onUndo: (sessionId) => undone.push(sessionId),
    onForce: (sessionId) => forced.push(sessionId),
  });
});

describe('toast', () => {
  it('is hidden without a message', () => {
    toast.update({ toast: null, undoId: null, forceId: null });
    assert.equal(toast.el.hidden, true);
  });

  it('shows a plain message with no undo', () => {
    toast.update({ toast: 'Session deleted', undoId: null, forceId: null });
    assert.equal(toast.el.hidden, false);
    assert.equal(one(toast.el, '.toast-message').textContent, 'Session deleted');
    assert.equal(one(toast.el, 'button').hidden, true);
  });

  it('offers an undo that unarchives the session it names', () => {
    toast.update({ toast: 'Session archived', undoId: 's-1', forceId: null });
    const undo = one(toast.el, 'button');
    assert.equal(undo.hidden, false);
    assert.equal(undo.textContent, 'Undo');
    undo.click();
    assert.deepEqual(undone, ['s-1']);
  });

  it('undoes only the latest toast', () => {
    toast.update({ toast: 'Session archived', undoId: 's-1', forceId: null });
    toast.update({ toast: 'Session archived', undoId: 's-2', forceId: null });
    one(toast.el, 'button').click();
    assert.deepEqual(undone, ['s-2']);
  });

  it('cannot undo once the offer is gone', () => {
    toast.update({ toast: 'Session archived', undoId: 's-1', forceId: null });
    toast.update({ toast: 'Session restored', undoId: null, forceId: null });
    one(toast.el, 'button').click();
    assert.deepEqual(undone, []);
    assert.equal(one(toast.el, 'button').hidden, true);
  });

  it('offers to archive a recently active session anyway', () => {
    toast.update({ toast: 'Active a minute ago', undoId: null, forceId: 's-3' });
    const [undo, force] = all(toast.el, 'button');
    assert.equal(undo.hidden, true);
    assert.equal(force.hidden, false);
    assert.equal(force.textContent, 'Archive anyway');
    force.click();
    assert.deepEqual(forced, ['s-3']);
    assert.deepEqual(undone, []);
  });

  it('rewrites its live region only when the message changes', () => {
    toast.update({ toast: 'Session deleted', undoId: null, forceId: null });
    const text = one(toast.el, '.toast-message').firstChild;
    toast.update({ toast: 'Session deleted', undoId: 's-1', forceId: null });
    assert.equal(one(toast.el, '.toast-message').firstChild, text);
    toast.update({ toast: 'Session restored', undoId: null, forceId: null });
    assert.notEqual(one(toast.el, '.toast-message').firstChild, text);
  });
});
