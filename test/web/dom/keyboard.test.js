import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { fakeEvent, installDom } from './dom.js';

installDom();
const { installKeyboard, isPlainKey } = await import('../../../src/web/js/ui/keyboard.js');

beforeEach(() => {
  installDom();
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

describe('isPlainKey', () => {
  /** @type {Record<string, [Record<string, unknown>, boolean]>} */
  const cases = {
    'the key pressed once': [{ key: 'Enter' }, true],
    'another key': [{ key: 'a' }, false],
    'a key held down': [{ key: 'Enter', repeat: true }, true],
    'a key of a composition': [{ key: 'Enter', isComposing: true }, false],
    'the key code an input method sends': [{ key: 'Enter', keyCode: 229 }, false],
  };
  for (const [name, [props, want]] of Object.entries(cases)) {
    it(`${want ? 'accepts' : 'refuses'} ${name}`, () => {
      const event = fakeEvent('keydown', {
        isComposing: false,
        repeat: false,
        keyCode: 13,
        ...props,
      });
      assert.equal(isPlainKey(/** @type {any} */ (event), 'Enter'), want);
    });
  }
});
