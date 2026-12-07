import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, focused, installDom } from './dom.js';

installDom();
const { make } = await import('../../../src/web/js/ui/dom.js');
const { closeOnBackdrop, trapTab } = await import('../../../src/web/js/ui/trap.js');
const { createOverlay, dialogHead } = await import('../../../src/web/js/ui/overlay.js');

beforeEach(() => {
  installDom();
});

/**
 * @param {Record<string, unknown>} [props]
 * @returns {any}
 */
function tab(props = {}) {
  const event = fakeEvent('keydown', {
    key: 'Tab',
    shiftKey: false,
    defaultPrevented: false,
    ...props,
  });
  event.preventDefault = () => {
    event.defaultPrevented = true;
  };
  return event;
}

describe('trapTab', () => {
  /** @type {HTMLElement} */
  let dialog;
  /** @type {any[]} */
  let stops;

  beforeEach(() => {
    dialog = make(
      'div',
      null,
      make('button', { type: 'button', hidden: true }, 'hidden'),
      make('button', { type: 'button' }, 'first'),
      make('a', null, 'anchor without href'),
      make('button', { type: 'button', tabindex: -1 }, 'skipped'),
      make('textarea'),
      make('button', { type: 'button', disabled: true }, 'disabled'),
      make('a', { href: 'https://example.com' }, 'link'),
      make('summary', null, 'last'),
    );
    stops = all(dialog, 'button, textarea, a, summary').filter(
      (node) => !node.hasAttribute('disabled') && !node.hidden,
    );
  });

  const first = () => stops.find((node) => node.textContent === 'first');
  const last = () => stops.find((node) => node.textContent === 'last');

  it('wraps from the last control to the first', () => {
    last().focus();
    const event = tab();
    trapTab(dialog, event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(focused(), first());
  });

  it('wraps back from the first control to the last with Shift', () => {
    first().focus();
    const event = tab({ shiftKey: true });
    trapTab(dialog, event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(focused(), last());
  });

  it('lets Tab move on inside the dialog', () => {
    const middle = stops.find((node) => node.tagName === 'TEXTAREA');
    middle.focus();
    const event = tab();
    trapTab(dialog, event);
    assert.equal(event.defaultPrevented, false);
    assert.equal(focused(), middle);
  });

  it('keeps focus where it is when nothing in the dialog can take it', () => {
    const empty = make('div', null, make('button', { type: 'button', disabled: true }));
    const event = tab();
    trapTab(empty, event);
    assert.equal(event.defaultPrevented, true);
  });
});

describe('closeOnBackdrop', () => {
  /** @type {HTMLElement} */
  let backdrop;
  /** @type {HTMLElement} */
  let inside;
  /** @type {number} */
  let closed;

  beforeEach(() => {
    closed = 0;
    inside = make('div', { class: 'dialog' });
    backdrop = make('div', { class: 'overlay' }, inside);
    closeOnBackdrop(backdrop, () => (closed += 1));
  });

  /**
   * @param {HTMLElement} pressed
   * @param {HTMLElement} released
   */
  const press = (pressed, released) => {
    pressed.dispatchEvent(fakeEvent('pointerdown'));
    released.dispatchEvent(fakeEvent('click'));
  };

  const cases = new Map([
    ['press and release on the backdrop', ['backdrop', 'backdrop', 1]],
    [
      'press inside, release on the backdrop (a drag out of a text selection)',
      ['inside', 'backdrop', 0],
    ],
    ['press on the backdrop, release inside', ['backdrop', 'inside', 0]],
    ['press and release inside', ['inside', 'inside', 0]],
  ]);
  for (const [name, [from, release, want]] of cases) {
    it(`${want === 1 ? 'closes on' : 'ignores'} ${name}`, () => {
      const nodes = { backdrop, inside };
      press(
        nodes[/** @type {'backdrop'|'inside'} */ (from)],
        nodes[/** @type {'backdrop'|'inside'} */ (release)],
      );
      assert.equal(closed, want);
    });
  }

  it('needs a fresh press for every close', () => {
    press(backdrop, backdrop);
    backdrop.dispatchEvent(fakeEvent('click'));
    assert.equal(closed, 1);
  });
});

describe('dialogHead', () => {
  it('builds a heading and a close button that closes', () => {
    let closed = 0;
    const head = dialogHead({ title: 'Clean up', id: 'cleanup-heading', onClose: () => closed++ });
    assert.equal(head.heading.textContent, 'Clean up');
    assert.equal(head.heading.getAttribute('id'), 'cleanup-heading');
    assert.equal(head.closeButton.getAttribute('aria-label'), 'Close');
    head.closeButton.dispatchEvent(fakeEvent('click'));
    assert.equal(closed, 1);
  });
});

describe('createOverlay', () => {
  /**
   * @param {object} [options]
   * @param {boolean} [options.keep]
   * @param {boolean} [options.withFallback]
   */
  function setup({ keep = false, withFallback = false } = {}) {
    const opener = make('button', { type: 'button' }, 'open');
    const inner = make('button', { type: 'button' }, 'inner');
    const panel = make('div', { class: 'dialog' }, inner);
    const calls = { closed: 0, fallback: 0 };
    const overlay = createOverlay({
      panel,
      onClose: () => calls.closed++,
      fallbackFocus: withFallback ? () => calls.fallback++ : undefined,
      keepFocus: () => keep,
    });
    globalThis.document.body.append(opener, overlay.el);
    opener.focus();
    return { opener, inner, panel, calls, overlay };
  }

  /** @type {Record<string, {options: {keep?: boolean, withFallback?: boolean}, detach: boolean, focus: 'opener'|'inner'|'fallback'}>} */
  const cases = {
    'gives the focus back to the opener': { options: {}, detach: false, focus: 'opener' },
    'leaves the focus when it moved on already': {
      options: { keep: true },
      detach: false,
      focus: 'inner',
    },
    'falls back when the opener is gone': {
      options: { withFallback: true },
      detach: true,
      focus: 'fallback',
    },
  };
  for (const [name, { options, detach, focus }] of Object.entries(cases)) {
    it(name, () => {
      const { opener, inner, overlay, calls } = setup(options);
      assert.equal(overlay.toggle(true), 'opened');
      assert.equal(overlay.el.hidden, false);
      inner.focus();
      if (detach) {
        opener.remove();
      }
      assert.equal(overlay.toggle(false), 'closed');
      assert.equal(overlay.el.hidden, true);
      const want = { opener, inner, fallback: inner }[focus];
      assert.equal(focused(), want);
      assert.equal(calls.fallback, focus === 'fallback' ? 1 : 0);
    });
  }

  it('reports no change when the visibility stays', () => {
    const { overlay } = setup();
    assert.equal(overlay.toggle(false), null);
    overlay.toggle(true);
    assert.equal(overlay.toggle(true), null);
  });

  it('traps Tab and closes on the backdrop', () => {
    const { inner, overlay, panel, calls } = setup();
    overlay.toggle(true);
    inner.focus();
    const event = tab();
    panel.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    overlay.el.dispatchEvent(fakeEvent('pointerdown'));
    overlay.el.dispatchEvent(fakeEvent('click'));
    assert.equal(calls.closed, 1);
  });
});
