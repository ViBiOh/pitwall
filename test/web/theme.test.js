import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { initialState, reducer } from '../../src/web/js/lib/store.js';
import {
  DEFAULT_THEME,
  currentTheme,
  isWakeCall,
  pickReply,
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

  const hud = /** @type {import('../../src/protocol.js').ThemeInfo} */ (INFO.themes[0]);
  const wakeCases = {
    'the name first': { theme: hud, text: 'Jarvis, run the tests', want: true },
    'the name in lowercase': { theme: hud, text: 'jarvis?', want: true },
    'the name in capitals mid sentence': { theme: hud, text: 'Can you, JARVIS, help', want: true },
    'the name at the end': { theme: hud, text: 'thanks jarvis', want: true },
    'the name inside a word': { theme: hud, text: 'jarvisify this', want: true },
    'a prompt without the name': { theme: hud, text: 'Run the tests', want: false },
    'the name in a theme without a wake word': {
      theme: DEFAULT_THEME,
      text: 'Jarvis, run the tests',
      want: false,
    },
  };
  for (const [name, { theme, text, want }] of Object.entries(wakeCases)) {
    it(`treats ${name} as ${want ? 'a' : 'no'} wake call`, () => {
      assert.equal(isWakeCall(theme, text), want);
    });
  }

  it('picks a reply from the random number, none for a theme without replies', () => {
    assert.deepEqual(
      [0, 0.49, 0.5, 0.999].map((random) => pickReply(hud, random)),
      ['At your service, sir.', 'At your service, sir.', 'Right away, sir.', 'Right away, sir.'],
    );
    assert.equal(pickReply(DEFAULT_THEME, 0.5), null);
  });
});
