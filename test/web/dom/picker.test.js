import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, focused, installDom, one, pause } from './dom.js';
import { INFO, TWO_HARNESSES, run } from './state.js';

installDom();
const { createPicker } = await import('../../../src/web/js/ui/picker.js');

const NOTE = 'Project settings and hooks in this folder will load';

/** @type {ReturnType<typeof createPicker>} */
let picker;
/** @type {string[]} */
let started;
/** @type {(string|null)[]} */
let startedOn;
/** @type {(string|null)[]} */
let modes;
/** @type {string|null} */
let complaint;

const state = () =>
  run([
    { type: 'info/loaded', info: INFO, preferredMode: null },
    { type: 'ui/open', name: 'picker', open: true },
  ]);
const input = () => one(picker.el, '#picker-path');
const note = () => one(picker.el, '.picker-note');
const rows = () => all(picker.el, '.picker-row');
const selected = () =>
  rows()
    .filter((row) => row.getAttribute('aria-selected') === 'true')
    .map((row) => row.dataset.path);
const submit = () => one(picker.el, 'form').dispatchEvent(fakeEvent('submit'));
const modeSelect = () => one(picker.el, 'select[aria-label="Permission mode"]');
const harnessSelect = () => /** @type {HTMLSelectElement} */ (one(picker.el, '#picker-harness'));
/** @param {any} node */
const fieldOf = (node) => node.parentNode.parentNode;

/** @param {string} harness */
function chooseHarness(harness) {
  harnessSelect().value = harness;
  harnessSelect().dispatchEvent(fakeEvent('change'));
}

/** @param {string|null} [defaultHarness] */
function offerTwo(defaultHarness = null) {
  const info = { ...TWO_HARNESSES, defaultHarness };
  picker.update(
    run([
      { type: 'info/loaded', info, preferredMode: null },
      { type: 'ui/open', name: 'picker', open: true },
    ]),
    true,
  );
}

/** @param {string} key */
function press(key) {
  const keydown = fakeEvent('keydown', { key });
  input().dispatchEvent(keydown);
  return keydown.defaultPrevented;
}

/** @param {string} text */
function typePath(text) {
  input().value = text;
  input().dispatchEvent(fakeEvent('input'));
}

beforeEach(() => {
  installDom();
  started = [];
  startedOn = [];
  modes = [];
  complaint = null;
  picker = createPicker({
    onCancel: () => {},
    onStart: async (path, harness) => {
      started.push(path);
      startedOn.push(harness);
      return complaint;
    },
    onMode: (mode) => modes.push(mode),
  });
  picker.update(state(), true);
});

describe('project picker', () => {
  it('lists favorites first, then the default and recent projects', () => {
    assert.deepEqual(
      rows().map((row) => row.dataset.path),
      ['/work/tunnel', '/work/app', '/work/other'],
    );
  });

  it('opens on the first favorite so Enter starts right away', async () => {
    assert.deepEqual(selected(), ['/work/tunnel']);
    assert.equal(focused(), input());
    submit();
    await pause();
    assert.deepEqual(started, ['/work/tunnel']);
  });

  it('starts a recent project with one click', async () => {
    rows()[2].click();
    await pause();
    assert.deepEqual(started, ['/work/other']);
  });

  it('warns about a folder the user has not opened before', () => {
    assert.equal(note().hidden, true);
    typePath('/work/brand-new');
    assert.equal(note().hidden, false);
    assert.equal(note().textContent, NOTE);
  });

  it('does not warn about a favorite or a recent project, however it is typed', () => {
    for (const path of ['/work/tunnel', '/work/other/', '  /work/app  ']) {
      typePath(path);
      assert.equal(note().hidden, true, path);
    }
  });

  it('does not warn about an empty field or after picking a listed row', () => {
    typePath('/work/brand-new');
    typePath('');
    assert.equal(note().hidden, true);
    typePath('/work/brand-new');
    press('ArrowDown');
    assert.equal(note().hidden, true);
  });

  it('starts a typed path with the spaces trimmed', async () => {
    typePath('  /work/brand-new ');
    one(picker.el, 'form').dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.deepEqual(started, ['/work/brand-new']);
  });

  it('shows the server complaint and keeps the dialog for another try', async () => {
    complaint = 'That directory is outside the root';
    typePath('/etc');
    one(picker.el, 'form').dispatchEvent(fakeEvent('submit'));
    await pause();
    const error = one(picker.el, '.error-text');
    assert.equal(error.hidden, false);
    assert.equal(error.textContent, complaint);
    typePath('/work/app');
    assert.equal(error.hidden, true);
  });

  it('asks for a directory instead of starting with nothing', async () => {
    typePath('');
    one(picker.el, 'form').dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.deepEqual(started, []);
    assert.equal(one(picker.el, '.error-text').textContent, 'Enter a directory');
  });

  it('reports the mode picked for the next session', () => {
    modeSelect().value = 'plan';
    modeSelect().dispatchEvent(fakeEvent('change'));
    assert.deepEqual(modes, ['plan']);
  });

  it('asks no permission mode when the next session runs on a harness without modes', () => {
    const shown = () => [fieldOf(modeSelect()).hidden, one(picker.el, '.picker-hint').hidden];
    assert.deepEqual(shown(), [false, false]);
    offerTwo();
    chooseHarness('pi');
    assert.deepEqual(shown(), [true, true]);
    chooseHarness('claude');
    assert.deepEqual(shown(), [false, false]);
  });

  it('shows the mode icon of the header in front of the mode select', () => {
    const select = modeSelect();
    const [iconNode, last] = /** @type {any} */ (select).parentNode.childNodes;
    assert.equal(iconNode.className, 'choice-icon choice-icon-mode');
    assert.equal(last, select);
  });

  it('asks no harness while the server offers one', async () => {
    assert.equal(fieldOf(harnessSelect()).hidden, true);
    submit();
    await pause();
    assert.deepEqual(startedOn, [null]);
  });

  it('starts a session on the harness chosen for it', async () => {
    offerTwo();
    assert.equal(fieldOf(harnessSelect()).hidden, false);
    chooseHarness('pi');
    submit();
    await pause();
    assert.deepEqual([started, startedOn], [['/work/tunnel'], ['pi']]);
  });

  it('asks for a harness instead of picking one', async () => {
    offerTwo();
    submit();
    await pause();
    assert.deepEqual(started, []);
    assert.equal(one(picker.el, '.error-text').textContent, 'Choose a harness');
    assert.equal(focused(), harnessSelect());
    chooseHarness('claude');
    assert.equal(one(picker.el, '.error-text').hidden, true);
  });

  it('forgets the harness of the previous session when it opens again', () => {
    offerTwo();
    chooseHarness('pi');
    picker.update(state(), false);
    offerTwo();
    assert.equal(harnessSelect().value, '');
  });

  it('selects the default harness of the server each time it opens', async () => {
    picker.update(state(), false);
    offerTwo('pi');
    assert.equal(harnessSelect().value, 'pi');
    assert.equal(fieldOf(modeSelect()).hidden, true);
    chooseHarness('claude');
    picker.update(state(), false);
    offerTwo('pi');
    assert.equal(harnessSelect().value, 'pi');
    submit();
    await pause();
    assert.deepEqual(startedOn, ['pi']);
  });

  it('moves between rows with the arrow keys, wrapping at both ends', () => {
    /** @type {[string, string][]} */
    const steps = [
      ['ArrowDown', '/work/app'],
      ['ArrowDown', '/work/other'],
      ['ArrowDown', '/work/tunnel'],
      ['ArrowUp', '/work/other'],
    ];
    for (const [key, want] of steps) {
      assert.equal(press(key), true);
      assert.deepEqual(selected(), [want], key);
    }
    assert.equal(focused(), input());
  });

  it('filters the projects by name as the user types and starts the first match', async () => {
    typePath('oth');
    assert.deepEqual(
      rows().map((row) => row.dataset.path),
      ['/work/other'],
    );
    assert.deepEqual(selected(), ['/work/other']);
    assert.equal(note().hidden, true);
    submit();
    await pause();
    assert.deepEqual(started, ['/work/other']);
  });

  it('starts another match picked with the arrow keys', async () => {
    typePath('work');
    assert.equal(rows().length, 3);
    press('ArrowDown');
    submit();
    await pause();
    assert.deepEqual(started, ['/work/app']);
  });

  it('starts what was typed when no project matches', async () => {
    typePath('nothing');
    assert.deepEqual(rows(), []);
    assert.equal(press('ArrowDown'), true);
    assert.equal(note().hidden, false);
    submit();
    await pause();
    assert.deepEqual(started, ['nothing']);
  });

  it('lists every project while a path is typed', () => {
    typePath('/work/ot');
    assert.equal(rows().length, 3);
    assert.deepEqual(selected(), []);
  });
});
