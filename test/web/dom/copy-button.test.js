import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { installDom, one } from './dom.js';

installDom();
const { copyButton, setCopyFailureHandler, setCopySuccessHandler } =
  await import('../../../src/web/js/ui/copy-button.js');

const { COPIED_MS } = await import('../../../src/web/js/constants.js');

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** @type {string[]} */
let copied;
/** @type {boolean} */
let clipboardFails;
/** @type {number} */
let failures;

beforeEach(() => {
  installDom();
  copied = [];
  clipboardFails = false;
  failures = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (/** @type {string} */ text) => {
          if (clipboardFails) {
            throw new Error('denied');
          }
          copied.push(text);
        },
      },
    },
  });
  setCopyFailureHandler(() => (failures += 1));
  mock.timers.enable({ apis: ['setTimeout'] });
});

afterEach(() => mock.timers.reset());

describe('copyButton', () => {
  it('is named for what it copies', () => {
    const button = copyButton('text', 'Copy line: ls');
    assert.equal(button.getAttribute('aria-label'), 'Copy line: ls');
    assert.equal(button.getAttribute('type'), 'button');
  });

  it('copies its text and shows a check until the timer ends', async () => {
    const button = copyButton('rm -rf x', 'Copy');
    const before = one(button, 'svg, span, path');
    button.dispatchEvent(/** @type {any} */ ({ type: 'click' }));
    await settle();
    assert.deepEqual(copied, ['rm -rf x']);
    assert.notEqual(one(button, 'svg, span, path'), before);
    assert.equal(failures, 0);
    mock.timers.tick(5000);
    assert.equal(button.childNodes.length, 1);
  });

  it('keeps the check for a full delay after a second click, and announces each copy', async () => {
    let announced = 0;
    setCopySuccessHandler(() => (announced += 1));
    const button = copyButton('x', 'Copy');
    const click = () => button.dispatchEvent(/** @type {any} */ ({ type: 'click' }));
    click();
    await settle();
    mock.timers.tick(COPIED_MS - 500);
    click();
    await settle();
    const check = button.childNodes[0];
    mock.timers.tick(COPIED_MS - 500);
    assert.equal(button.childNodes[0], check);
    mock.timers.tick(500);
    assert.notEqual(button.childNodes[0], check);
    assert.equal(announced, 2);
    setCopySuccessHandler(() => {});
  });

  it('reads a text function on every click', async () => {
    let text = 'first';
    const button = copyButton(() => text, 'Copy');
    button.dispatchEvent(/** @type {any} */ ({ type: 'click' }));
    await settle();
    text = 'second';
    button.dispatchEvent(/** @type {any} */ ({ type: 'click' }));
    await settle();
    assert.deepEqual(copied, ['first', 'second']);
  });

  it('tells the failure handler when the browser refuses', async () => {
    clipboardFails = true;
    const button = copyButton('x', 'Copy');
    const before = button.childNodes[0];
    button.dispatchEvent(/** @type {any} */ ({ type: 'click' }));
    await settle();
    assert.equal(failures, 1);
    assert.equal(button.childNodes[0], before);
  });
});
