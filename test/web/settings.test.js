import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createSettings } from '../../src/web/js/lib/settings.js';
import { STORAGE_KEYS } from '../../src/web/js/lib/storage-keys.js';

/** @typedef {import('../../src/web/js/lib/state.js').Action} Action */

/** @type {Map<string, string>} */
let stored;
/** @type {Action[]} */
let actions;
/** @type {(string|null)[]} */
let themes;
let state = { folded: /** @type {string[]} */ ([]), sidebarWidth: 300 };
/** @type {ReturnType<typeof createSettings>} */
let settings;

/**
 * @param {string|null} key
 * @param {string|null} newValue
 */
const storageEvent = (key, newValue) => ({ key, newValue });

beforeEach(() => {
  stored = new Map();
  actions = [];
  themes = [];
  state = { folded: [], sidebarWidth: 300 };
  settings = createSettings({
    prefs: {
      read: (key) => stored.get(key) ?? null,
      write: (key, value) => void stored.set(key, value),
    },
    getState: () => /** @type {any} */ (state),
    dispatch: (action) => void actions.push(action),
    showTheme: (theme) => void themes.push(theme),
  });
});

describe('settings', () => {
  it('restores every setting from the storage', () => {
    stored.set(STORAGE_KEYS.theme, 'hud');
    stored.set(STORAGE_KEYS.folded, '["/a"]');
    stored.set(STORAGE_KEYS.sidebarWidth, '320');
    settings.restore();
    assert.deepEqual(themes, ['hud']);
    assert.deepEqual(actions, [
      { type: 'folded/changed', value: ['/a'] },
      { type: 'sidebarWidth/changed', value: 320 },
    ]);
  });

  it('restores defaults when nothing was saved', () => {
    settings.restore();
    assert.deepEqual(themes, [null]);
    assert.deepEqual(actions, [
      { type: 'folded/changed', value: [] },
      { type: 'sidebarWidth/changed', value: 272 },
    ]);
  });

  /** @type {Record<string, {key: string|null, value: string|null, handled: boolean}>} */
  const followed = {
    'a theme from another tab': { key: STORAGE_KEYS.theme, value: 'snow', handled: true },
    'a cleared theme': { key: STORAGE_KEYS.theme, value: null, handled: true },
    'the folded list': { key: STORAGE_KEYS.folded, value: '["/b"]', handled: true },
    'the sidebar width': { key: STORAGE_KEYS.sidebarWidth, value: '250', handled: true },
    'the token, which is not a setting': { key: STORAGE_KEYS.token, value: 'x', handled: false },
    'a cleared storage': { key: null, value: null, handled: false },
    'a key of the object prototype': { key: 'constructor', value: 'x', handled: false },
  };
  for (const [name, { key, value, handled }] of Object.entries(followed)) {
    it(`follows ${name}`, () => {
      assert.equal(settings.follow(storageEvent(key, value)), handled);
      assert.equal(themes.length + actions.length > 0, handled);
    });
  }

  it('saves the folded list once per change and not when it came from another tab', () => {
    settings.saveFolded();
    assert.equal(stored.has(STORAGE_KEYS.folded), false);
    state.folded = ['/a'];
    settings.saveFolded();
    settings.saveFolded();
    assert.equal(stored.get(STORAGE_KEYS.folded), '["/a"]');
    stored.delete(STORAGE_KEYS.folded);
    settings.follow(storageEvent(STORAGE_KEYS.folded, '["/b"]'));
    state.folded = ['/b'];
    settings.saveFolded();
    assert.equal(stored.has(STORAGE_KEYS.folded), false);
  });

  it('saves the theme and the sidebar width on demand', () => {
    settings.saveTheme('hud');
    settings.saveSidebarWidth();
    assert.equal(stored.get(STORAGE_KEYS.theme), 'hud');
    assert.equal(stored.get(STORAGE_KEYS.sidebarWidth), '300');
  });
});
