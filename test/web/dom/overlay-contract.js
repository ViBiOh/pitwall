import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeEvent, focused } from './dom.js';

/**
 * @typedef {object} OverlayHandle
 * @property {HTMLElement} el the backdrop
 * @property {HTMLElement} panel the dialog inside it
 * @property {() => void|Promise<void>} open shows the dialog
 * @property {() => void|Promise<void>} close hides it from outside, as the page does
 * @property {() => number} closeRequests how many times the dialog asked to be closed
 * @property {() => number} [fallbacks] how many times it asked for the fallback focus
 */

/**
 * What every dialog built by `createDialog` promises. Call it inside the `describe` whose
 * `beforeEach` builds the dialog, with a function that returns the current one.
 * @param {() => OverlayHandle} handle
 * @param {{ fallback?: boolean }} [options] fallback is false for a dialog with no fallback focus
 */
export function overlayContract(handle, { fallback = true } = {}) {
  describe('overlay contract', () => {
    it('gives the focus back to what opened it', async () => {
      const dialog = handle();
      await dialog.close();
      const opener = globalThis.document.createElement('button');
      globalThis.document.body.append(opener);
      opener.focus();
      await dialog.open();
      await dialog.close();
      assert.equal(focused(), opener);
      assert.equal(dialog.fallbacks?.() ?? 0, 0);
    });

    if (fallback) {
      it('hands the focus to the fallback when what opened it is gone', async () => {
        const dialog = handle();
        await dialog.close();
        const before = dialog.fallbacks?.() ?? 0;
        const opener = globalThis.document.createElement('button');
        globalThis.document.body.append(opener);
        opener.focus();
        await dialog.open();
        opener.remove();
        await dialog.close();
        assert.equal((dialog.fallbacks?.() ?? 0) - before, 1);
      });
    }

    it('closes on a press that starts and ends on the backdrop only', async () => {
      const dialog = handle();
      await dialog.close();
      await dialog.open();
      const before = dialog.closeRequests();
      dialog.panel.dispatchEvent(fakeEvent('pointerdown', { target: dialog.panel }));
      dialog.el.dispatchEvent(fakeEvent('click', { target: dialog.el }));
      assert.equal(dialog.closeRequests(), before, 'a press that started inside');
      dialog.el.dispatchEvent(fakeEvent('click', { target: dialog.el }));
      assert.equal(dialog.closeRequests(), before, 'a click without a press of its own');
      dialog.el.dispatchEvent(fakeEvent('pointerdown', { target: dialog.el }));
      dialog.el.dispatchEvent(fakeEvent('click', { target: dialog.el }));
      assert.equal(dialog.closeRequests(), before + 1, 'a press on the backdrop');
    });
  });
}
