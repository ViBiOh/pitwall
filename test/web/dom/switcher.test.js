import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { pastSession, summary } from '../helpers/events.js';
import { all, fakeEvent, focused, installDom, one } from './dom.js';
import { INFO, run } from './state.js';

installDom();
const { createSwitcher } = await import('../../../src/web/js/ui/switcher.js');

/** @type {ReturnType<typeof createSwitcher>} */
let switcher;
/** @type {string[]} */
let calls;

/** @param {boolean} [hasMore] */
const stateOf = (hasMore = false) =>
  run([
    { type: 'info/loaded', info: INFO, preferredMode: null },
    {
      type: 'stream/sessions',
      sessions: [
        summary({ id: 'l1', cwd: '/work/app', title: 'Fix the login', status: 'running' }),
      ],
    },
    {
      type: 'past/loaded',
      cwd: null,
      archived: false,
      items: [
        pastSession({ id: 'p1', cwd: '/work/app', title: 'Old login bug', lastModified: 2 }),
        pastSession({ id: 'p2', cwd: '/work/api', title: 'Write docs', lastModified: 1 }),
      ],
      hasMore,
      nextOffset: 2,
      append: false,
    },
  ]);
const input = () => one(switcher.el, '.switcher-input');
const options = () => all(switcher.el, '.switcher-option');
const titles = () => options().map((option) => one(option, '.switcher-title').textContent);
const selected = () =>
  options().findIndex((option) => option.getAttribute('aria-selected') === 'true');

/** @param {string} text */
function search(text) {
  input().value = text;
  input().dispatchEvent(fakeEvent('input'));
}

/** @param {string} key */
function press(key) {
  const keydown = fakeEvent('keydown', { key });
  input().dispatchEvent(keydown);
  return keydown.defaultPrevented;
}

beforeEach(() => {
  installDom();
  calls = [];
  switcher = createSwitcher({
    onClose: () => calls.push('close'),
    onOpen: (sessionId) => calls.push(`open ${sessionId}`),
  });
});

describe('switcher', () => {
  it('is hidden until opened, then lists every session with the search box focused', () => {
    switcher.update(stateOf(), false);
    assert.equal(switcher.el.hidden, true);
    switcher.update(stateOf(), true);
    assert.equal(switcher.el.hidden, false);
    assert.equal(focused(), input());
    assert.deepEqual(titles(), ['Fix the login', 'Old login bug', 'Write docs']);
    assert.equal(one(options()[0], '.switcher-status').textContent, 'Running');
    assert.equal(selected(), 0);
    assert.equal(input().getAttribute('aria-activedescendant'), options()[0].getAttribute('id'));
  });

  it('narrows the list as words are typed, the best match active', () => {
    switcher.update(stateOf(), true);
    press('ArrowDown');
    search('login');
    assert.deepEqual(titles(), ['Fix the login', 'Old login bug']);
    assert.equal(selected(), 0);
    search('nothing like it');
    assert.deepEqual(titles(), []);
    assert.equal(one(switcher.el, '.switcher-empty').hidden, false);
  });

  it('moves with the arrows, wrapping around, and opens the active session on Enter', () => {
    switcher.update(stateOf(), true);
    assert.equal(press('ArrowDown'), true);
    assert.equal(selected(), 1);
    press('ArrowUp');
    press('ArrowUp');
    assert.equal(selected(), 2);
    assert.equal(press('Enter'), true);
    assert.deepEqual(calls, ['open p2']);
  });

  it('opens a session on a click', () => {
    switcher.update(stateOf(), true);
    options()[1].click();
    assert.deepEqual(calls, ['open p1']);
  });

  it('says when past sessions are missing, more to load or another project filtered out', () => {
    switcher.update(stateOf(), true);
    assert.equal(one(switcher.el, '.switcher-more').hidden, true);
    switcher.update(stateOf(true), true);
    assert.equal(one(switcher.el, '.switcher-more').hidden, false);
    switcher.update(run([{ type: 'filter/changed', cwd: '/work/app' }], stateOf()), true);
    assert.equal(one(switcher.el, '.switcher-more').hidden, false);
  });

  it('starts from an empty search each time and gives the focus back on close', () => {
    const opener = /** @type {any} */ (document.createElement('button'));
    opener.focus();
    switcher.update(stateOf(), true);
    search('docs');
    switcher.update(stateOf(), false);
    assert.equal(focused(), opener);
    switcher.update(stateOf(), true);
    assert.equal(input().value, '');
    assert.equal(titles().length, 3);
  });

  it('closes from its close button', () => {
    switcher.update(stateOf(), true);
    one(switcher.el, '[aria-label="Close"]').click();
    assert.deepEqual(calls, ['close']);
  });
});
