import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, installDom } from './dom.js';

installDom();
const { createModeSelect } = await import('../../../src/web/js/ui/mode-select.js');

/** @typedef {import('../../../src/protocol.js').PermissionMode} PermissionMode */

const MODES = /** @type {PermissionMode[]} */ (['default', 'acceptEdits', 'plan']);

/** @type {string[]} */
let changes;
/** @type {((value: {mode: PermissionMode}|null) => void)|null} */
let answer;
/** @type {ReturnType<typeof createModeSelect>} */
let modeSelect;

const select = () => /** @type {any} */ (modeSelect.el);
const values = () => all(select(), 'option').map((option) => option.value);

/** @param {string} value */
function pick(value) {
  select().value = value;
  select().dispatchEvent(fakeEvent('change'));
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  installDom();
  changes = [];
  answer = null;
  modeSelect = createModeSelect({
    onChange: (mode) => {
      changes.push(mode);
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  });
});

describe('mode select options', () => {
  it('lists the modes, each with a label and a hint', () => {
    modeSelect.update(MODES, 'default');
    assert.deepEqual(values(), MODES);
    assert.ok(all(select(), 'option').every((option) => option.title !== ''));
  });

  it('keeps the same options across updates with the same modes', () => {
    modeSelect.update(MODES, 'default');
    const before = all(select(), 'option');
    modeSelect.update(MODES, 'plan');
    assert.deepEqual(all(select(), 'option'), before);
  });

  it('is named for assistive technology', () => {
    assert.equal(select().getAttribute('aria-label'), 'Permission mode');
  });
});

describe('mode select pending value', () => {
  beforeEach(() => modeSelect.update(MODES, 'default'));

  it('reports the choice and keeps it on screen until the server confirms it', async () => {
    pick('plan');
    assert.deepEqual(changes, ['plan']);
    modeSelect.update(MODES, 'default');
    assert.equal(select().value, 'plan');
    /** @type {any} */ (answer)({ mode: 'plan' });
    await settle();
    modeSelect.update(MODES, 'default');
    assert.equal(select().value, 'plan');
    modeSelect.update(MODES, 'plan');
    assert.equal(select().value, 'plan');
  });

  it('goes back to the confirmed mode when the change fails', async () => {
    pick('plan');
    /** @type {any} */ (answer)(null);
    await settle();
    assert.equal(select().value, 'default');
    modeSelect.update(MODES, 'default');
    assert.equal(select().value, 'default');
  });

  it('follows the server when it moves somewhere else while the change is pending', () => {
    pick('plan');
    modeSelect.update(MODES, 'acceptEdits');
    assert.equal(select().value, 'acceptEdits');
  });

  it('settles on the mode the server says is in effect, not the one picked', async () => {
    pick('plan');
    /** @type {any} */ (answer)({ mode: 'acceptEdits' });
    await settle();
    modeSelect.update(MODES, 'default');
    assert.equal(select().value, 'acceptEdits');
  });

  it('applies only the reply of the latest pick, whatever order they arrive in', async () => {
    /** @type {((value: {mode: PermissionMode}|null) => void)[]} */
    const replies = [];
    modeSelect = createModeSelect({
      onChange: () => new Promise((resolve) => replies.push(resolve)),
    });
    modeSelect.update(MODES, 'default');
    pick('acceptEdits');
    pick('plan');
    replies[1]({ mode: 'plan' });
    replies[0](null);
    await settle();
    assert.equal(select().value, 'plan');
  });
});
