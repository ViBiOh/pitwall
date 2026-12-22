import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { fakeEvent, installDom, one } from './dom.js';

installDom();
const { iconButton } = await import('../../../src/web/js/ui/buttons.js');
const { createBusy, createTicket } = await import('../../../src/web/js/ui/guards.js');
const { arrowTarget } = await import('../../../src/web/js/ui/listbox.js');
const { meter, setMeter } = await import('../../../src/web/js/ui/meter.js');
const { createPopover } = await import('../../../src/web/js/ui/popover.js');
const { make } = await import('../../../src/web/js/ui/dom.js');
const { dismissOnOutside } = await import('../../../src/web/js/ui/trap.js');

beforeEach(() => {
  installDom();
});

describe('iconButton', () => {
  it('names the button and gives it the same tooltip unless told otherwise', () => {
    /** @type {Record<string, [{label: string, tooltip?: string}, string, string]>} */
    const cases = {
      'label only': [{ label: 'Open menu' }, 'Open menu', 'Open menu'],
      'own tooltip': [{ label: 'Stop task', tooltip: 'Stop' }, 'Stop task', 'Stop'],
    };
    for (const [name, [options, label, title]] of Object.entries(cases)) {
      const button = iconButton({ icon: 'x', ...options });
      assert.equal(button.getAttribute('aria-label'), label, name);
      assert.equal(button.getAttribute('title'), title, name);
      assert.equal(button.getAttribute('class'), 'icon-button', name);
    }
  });

  it('shows the shortcut in the tooltip and announces it', () => {
    const button = iconButton({
      icon: 'x',
      label: 'Close',
      shortcut: { label: 'Esc', aria: 'Escape' },
      className: 'small',
    });
    assert.equal(button.getAttribute('title'), 'Close (Esc)');
    assert.equal(button.getAttribute('aria-keyshortcuts'), 'Escape');
    assert.equal(button.getAttribute('class'), 'icon-button small');
  });

  it('runs its click handler', () => {
    let clicks = 0;
    iconButton({ icon: 'x', label: 'Go', onClick: () => clicks++ }).click();
    assert.equal(clicks, 1);
  });
});

describe('meter', () => {
  it('caps the value and states its level and label', () => {
    const node = meter({
      className: 'quota-meter',
      reading: { percent: 140, level: 'high', label: 'Over' },
    });
    assert.equal(node.getAttribute('class'), 'meter quota-meter');
    assert.equal(Number(node.value), 100);
    assert.equal(node.dataset.level, 'high');
    assert.equal(node.getAttribute('aria-label'), 'Over');
    setMeter(node, { percent: 20, level: 'low', label: 'Fine' });
    assert.equal(Number(node.value), 20);
    assert.equal(node.dataset.level, 'low');
  });
});

describe('createTicket', () => {
  it('makes an earlier ticket stale once another begins or the ticket is cancelled', () => {
    const ticket = createTicket();
    const first = ticket.begin();
    assert.equal(ticket.isStale(first), false);
    const second = ticket.begin();
    assert.equal(ticket.isStale(first), true);
    ticket.cancel();
    assert.equal(ticket.isStale(second), true);
  });
});

describe('createBusy', () => {
  it('marks the form busy and disables the submit button until it ends', () => {
    const submit = /** @type {HTMLButtonElement} */ (make('button', { type: 'submit' }));
    const form = make('form', null, submit);
    const busy = createBusy({ form, submit });
    busy.begin();
    assert.deepEqual(
      [busy.active, submit.disabled, form.getAttribute('aria-busy')],
      [true, true, 'true'],
    );
    busy.end();
    assert.deepEqual(
      [busy.active, submit.disabled, form.getAttribute('aria-busy')],
      [false, false, null],
    );
  });
});

describe('arrowTarget', () => {
  /**
   * @param {string} key
   * @param {boolean} [isComposing]
   */
  const keydown = (key, isComposing = false) => {
    const event = fakeEvent('keydown', { key, isComposing, defaultPrevented: false });
    event.preventDefault = () => {
      event.defaultPrevented = true;
    };
    return event;
  };

  it('moves the active row, wrapping, and goes to the last row on ArrowUp from none', () => {
    /** @type {Record<string, [string, number, number, number|null]>} */
    const cases = {
      down: ['ArrowDown', 0, 3, 1],
      'down from the last': ['ArrowDown', 2, 3, 0],
      'up from the first': ['ArrowUp', 0, 3, 2],
      'up from none': ['ArrowUp', -1, 3, 2],
      'down from none': ['ArrowDown', -1, 3, 0],
      'empty list': ['ArrowDown', -1, 0, -1],
      'another key': ['a', 0, 3, null],
    };
    for (const [name, [key, active, length, want]] of Object.entries(cases)) {
      const event = keydown(key);
      assert.equal(arrowTarget(event, active, length), want, name);
      assert.equal(event.defaultPrevented, want !== null, name);
    }
  });

  it('leaves a key press during composition alone', () => {
    const event = keydown('ArrowDown', true);
    assert.equal(arrowTarget(event, 0, 3), null);
    assert.equal(event.defaultPrevented, false);
  });
});

describe('createPopover', () => {
  it('draws and takes the focus when it opens, and only draws while it stays open', () => {
    const inner = make('button', { type: 'button' });
    const popover = createPopover({ title: 'Title', label: 'Name', children: [inner] });
    document.body.append(popover.el);
    /** @type {boolean[]} */
    const draws = [];
    assert.equal(popover.el.getAttribute('aria-label'), 'Name');
    assert.equal(one(popover.el, '.popover-title').textContent, 'Title');
    assert.equal(
      popover.toggle(false, () => draws.push(true)),
      false,
    );
    assert.equal(
      popover.toggle(true, (opened) => draws.push(opened)),
      true,
    );
    assert.equal(document.activeElement, popover.el);
    popover.toggle(true, (opened) => draws.push(opened));
    assert.deepEqual(draws, [true, false]);
    popover.toggle(false, () => draws.push(true));
    assert.equal(popover.el.hidden, true);
  });
});

describe('dismissOnOutside', () => {
  it('dismisses on a press outside the panels while armed, and only then', () => {
    const inside = make('div', null);
    const outside = make('div', null);
    document.body.append(inside, outside);
    let dismissed = 0;
    const dismiss = dismissOnOutside({ panels: () => [inside], onDismiss: () => dismissed++ });
    const press = (/** @type {Node} */ target) =>
      document.dispatchEvent(fakeEvent('pointerdown', { target }));
    press(outside);
    assert.equal(dismissed, 0);
    dismiss.arm();
    dismiss.arm();
    press(inside);
    assert.equal(dismissed, 0);
    press(outside);
    assert.equal(dismissed, 1);
    dismiss.disarm();
    press(outside);
    assert.equal(dismissed, 1);
  });
});
