import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, focused, installDom, one } from './dom.js';

installDom();
const { createHelp } = await import('../../../src/web/js/ui/help.js');

beforeEach(() => {
  installDom();
});

describe('help overlay', () => {
  /** @type {number} */
  let closed;
  /** @type {number} */
  let fallbacks;
  /** @type {ReturnType<typeof createHelp>} */
  let help;

  beforeEach(() => {
    closed = 0;
    fallbacks = 0;
    help = createHelp({ onClose: () => (closed += 1), fallbackFocus: () => (fallbacks += 1) });
  });

  it('is hidden until opened, then takes focus on its close button', () => {
    assert.equal(help.el.hidden, true);
    help.update(true);
    assert.equal(help.el.hidden, false);
    assert.equal(focused(), one(help.el, 'button'));
  });

  it('does not steal focus again on an update while open', () => {
    help.update(true);
    const outside = installDom().document.body;
    outside.focus();
    help.update(true);
    assert.equal(focused(), outside);
  });

  it('gives the focus back to what opened it, else to the fallback', () => {
    const opener = globalThis.document.createElement('button');
    globalThis.document.body.append(opener);

    /** @type {Record<string, {connected: boolean, want: () => unknown, wantFallbacks: number}>} */
    const cases = {
      'opener still on the page': { connected: true, want: () => opener, wantFallbacks: 0 },
      'opener gone': { connected: false, want: () => one(help.el, 'button'), wantFallbacks: 1 },
    };

    for (const [name, { connected, want, wantFallbacks }] of Object.entries(cases)) {
      fallbacks = 0;
      opener.focus();
      help.update(true);
      if (!connected) {
        opener.remove();
      }
      help.update(false);
      assert.equal(focused(), want(), name);
      assert.equal(fallbacks, wantFallbacks, name);
    }
  });

  it('closes from the button and from a press on the backdrop only', () => {
    help.update(true);
    one(help.el, 'button').click();
    assert.equal(closed, 1);
    help.el.dispatchEvent(fakeEvent('pointerdown'));
    help.el.dispatchEvent(fakeEvent('click'));
    assert.equal(closed, 2);
    const dialog = one(help.el, '.dialog');
    dialog.dispatchEvent(fakeEvent('pointerdown'));
    dialog.dispatchEvent(fakeEvent('click'));
    assert.equal(closed, 2);
  });

  it('lists every shortcut as a keyed row and states the composer rules', () => {
    const rows = all(help.el, 'tr').map((row) => row.textContent);
    assert.ok(rows.length >= 10);
    assert.ok(rows.some((row) => row.includes('when it is empty')));
    assert.ok(rows.some((row) => row.includes('while a request waits')));
  });
});
