import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, focused, installDom, one } from './dom.js';
import { overlayContract } from './overlay-contract.js';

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

  overlayContract(() => ({
    el: help.el,
    panel: one(help.el, '.dialog'),
    open: () => help.update(true),
    close: () => help.update(false),
    closeRequests: () => closed,
    fallbacks: () => fallbacks,
  }));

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

  it('closes from its close button', () => {
    help.update(true);
    one(help.el, 'button').click();
    assert.equal(closed, 1);
  });

  it('lists every shortcut as a keyed row and states the composer rules', () => {
    const rows = all(help.el, 'tr').map((row) => row.textContent);
    assert.ok(rows.length >= 10);
    assert.ok(rows.some((row) => row.includes('when it is empty')));
    assert.ok(rows.some((row) => row.includes('while a request waits')));
  });
});
