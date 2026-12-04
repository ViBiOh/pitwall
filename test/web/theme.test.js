import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { initialState, reducer } from '../../src/web/js/lib/store.js';
import {
  DEFAULT_THEME,
  currentTheme,
  productName,
  themeChoices,
} from '../../src/web/js/lib/theme.js';
import { INFO } from './dom/state.js';

/** @typedef {import('../../src/web/js/lib/store.js').Action} Action */

/** @param {Action[]} actions */
const stateOf = (actions) => actions.reduce(reducer, initialState);
const loaded = /** @type {Action} */ ({ type: 'info/loaded', info: INFO, preferredMode: null });

describe('theme', () => {
  it('offers Default first, then the themes of the server', () => {
    assert.deepEqual(
      themeChoices(stateOf([loaded])).map((theme) => theme.id),
      ['default', 'hud', 'snow'],
    );
    assert.deepEqual(themeChoices(initialState), [DEFAULT_THEME]);
  });

  const cases = {
    'a theme of the server': { actions: [loaded], theme: 'hud', want: 'hud' },
    'the default theme': { actions: [loaded], theme: 'default', want: 'default' },
    'a theme the server no longer has': { actions: [loaded], theme: 'gone', want: 'default' },
    'a theme before the server info': { actions: [], theme: 'hud', want: 'default' },
  };
  for (const [name, { actions, theme, want }] of Object.entries(cases)) {
    it(`resolves ${name}`, () => {
      const state = stateOf([...actions, { type: 'theme/changed', theme }]);
      assert.equal(currentTheme(state).id, want);
    });
  }

  it('names the product after the theme, pitwall by default', () => {
    assert.deepEqual(themeChoices(stateOf([loaded])).map(productName), [
      'pitwall',
      'JARVIS',
      'pitwall',
    ]);
  });
});
