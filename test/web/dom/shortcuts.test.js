import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, focused, installDom, one } from './dom.js';

installDom();
const { createHelp, installKeyboard } = await import('../../../src/web/js/ui/shortcuts.js');

beforeEach(() => {
  installDom();
});

describe('help overlay', () => {
  /** @type {number} */
  let closed;
  /** @type {ReturnType<typeof createHelp>} */
  let help;

  beforeEach(() => {
    closed = 0;
    help = createHelp({ onClose: () => (closed += 1) });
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

describe('installKeyboard', () => {
  /** @type {string[]} */
  let commands;
  /** @type {() => void} */
  let uninstall;
  /** @type {boolean} */
  let prevented;

  beforeEach(() => {
    commands = [];
    uninstall = installKeyboard({
      getContext: () => /** @type {any} */ ({ typing: false, overlay: false }),
      onCommand: (command) => commands.push(JSON.stringify(command)),
    });
  });

  /** @param {Record<string, unknown>} props */
  function press(props) {
    const event = fakeEvent('keydown', {
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      defaultPrevented: false,
      ...props,
    });
    event.preventDefault = () => {
      event.defaultPrevented = true;
    };
    globalThis.document.dispatchEvent(event);
    prevented = event.defaultPrevented;
  }

  it('turns a key into a command and stops the browser from handling it', () => {
    press({ key: '?', code: 'Slash', shiftKey: true });
    assert.equal(commands.length, 1);
    assert.equal(prevented, true);
  });

  it('ignores a key that is no shortcut', () => {
    press({ key: 'q', code: 'KeyQ' });
    assert.deepEqual(commands, []);
    assert.equal(prevented, false);
  });

  it('stops listening once uninstalled', () => {
    uninstall();
    press({ key: '?', code: 'Slash', shiftKey: true });
    assert.deepEqual(commands, []);
  });
});
