import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { fakeEvent, focused, installDom, one } from './dom.js';

installDom();
const { createLogin } = await import('../../../src/web/js/ui/login.js');

/** @type {string[]} */
let submitted;
/** @type {ReturnType<typeof createLogin>} */
let login;

const input = () => one(login.el, 'input');
const error = () => one(login.el, '.login-error');

beforeEach(() => {
  installDom();
  submitted = [];
  login = createLogin({ onSubmit: (value) => submitted.push(value) });
});

describe('login screen', () => {
  it('submits the pasted link trimmed and clears the field', () => {
    input().value = '  http://localhost:7000/#login=abc  ';
    one(login.el, 'form').dispatchEvent(fakeEvent('submit'));
    assert.deepEqual(submitted, ['http://localhost:7000/#login=abc']);
    assert.equal(input().value, '');
  });

  it('submits an empty value so the stored token gets a try', () => {
    one(login.el, 'form').dispatchEvent(fakeEvent('submit'));
    assert.deepEqual(submitted, ['']);
  });

  it('does not reload the page on submit', () => {
    const event = fakeEvent('submit');
    one(login.el, 'form').dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  });

  it('shows a message as an alert and hides it without one', () => {
    login.update('This login link expired', null);
    assert.equal(error().hidden, false);
    assert.equal(error().getAttribute('role'), 'alert');
    assert.equal(error().textContent, 'This login link expired');
    login.update(null, null);
    assert.equal(error().hidden, true);
  });

  it('leaves an unchanged message alone so a screen reader announces it once', () => {
    login.update('This login link expired', null);
    const written = error().firstChild;
    login.update('This login link expired', 'devbox');
    assert.equal(error().firstChild, written);
    login.update('Another message', null);
    assert.notEqual(error().firstChild, written);
  });

  it('names the server of an earlier visit', () => {
    const name = one(login.el, '.login-host');
    login.update(null, null);
    assert.equal(name.hidden, true);
    login.update(null, 'devbox');
    assert.equal(name.hidden, false);
    assert.equal(name.textContent, 'devbox');
  });

  it('shows the mark of the app, as decoration next to the name', () => {
    const mark = one(login.el, '.login-mark');
    assert.equal(mark.getAttribute('src'), '/icon.svg');
    assert.equal(mark.getAttribute('alt'), '');
    assert.match(login.el.textContent, /pitwall/);
  });

  it('focuses the field', () => {
    login.focus();
    assert.equal(focused(), input());
  });

  it('tells the user how to get a link, without the word workspace', () => {
    const text = login.el.textContent;
    assert.match(text, /make url/);
    assert.doesNotMatch(text, /workspace/i);
  });
});
