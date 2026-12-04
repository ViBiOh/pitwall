import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, installDom, one } from './dom.js';

installDom();
const { createWakeOverlay } = await import('../../../src/web/js/ui/wake-overlay.js');

/** @type {ReturnType<typeof createWakeOverlay>} */
let overlay;

beforeEach(() => {
  installDom();
  overlay = createWakeOverlay();
});

describe('wake overlay', () => {
  it('is hidden until a theme answers a wake call', () => {
    overlay.update(null);
    assert.equal(overlay.el.hidden, true);
    assert.equal(overlay.el.getAttribute('role'), 'status');
  });

  it('shows a reactor for the theme to draw and announces the reply', () => {
    overlay.update({ reply: 'Right away, sir.', count: 1 });
    assert.equal(overlay.el.hidden, false);
    assert.equal(one(overlay.el, '.wake-reactor').getAttribute('aria-hidden'), 'true');
    assert.equal(one(overlay.el, '.wake-reply').textContent, 'Right away, sir.');
  });

  it('keeps the card of a call across renders and starts a new one for the next call', () => {
    overlay.update({ reply: 'Right away, sir.', count: 1 });
    const first = one(overlay.el, '.wake-card');
    overlay.update({ reply: 'Right away, sir.', count: 1 });
    assert.equal(one(overlay.el, '.wake-card'), first);
    overlay.update({ reply: 'As you wish.', count: 2 });
    assert.notEqual(one(overlay.el, '.wake-card'), first);
    assert.equal(all(overlay.el, '.wake-card').length, 1);
    assert.equal(one(overlay.el, '.wake-reply').textContent, 'As you wish.');
  });

  it('hides again once the call is over', () => {
    overlay.update({ reply: 'Right away, sir.', count: 1 });
    overlay.update(null);
    assert.equal(overlay.el.hidden, true);
  });
});
