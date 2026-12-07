import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { WAKE_EFFECT_MS } from '../../../src/web/js/constants.js';
import { initialState } from '../../../src/web/js/lib/store.js';
import { createThemeEffects } from '../../../src/web/js/ui/theme-effects.js';
import { createFakeTimers } from '../helpers/fake-net.js';

class FakeMeta {
  /** @param {string} content */
  constructor(content) {
    this.content = content;
    /** @type {Record<string, string|undefined>} */
    this.dataset = {};
  }
}
Object.assign(globalThis, { HTMLMetaElement: FakeMeta });

const JARVIS = {
  id: 'jarvis',
  label: 'Jarvis',
  themeColor: '#001122',
  wakeWord: 'jarvis',
  wakeReplies: ['At your service', 'Online'],
};

/** @param {{themes?: unknown[], theme?: string}} [options] */
function setup({ themes = [JARVIS], theme = 'jarvis' } = {}) {
  const fake = createFakeTimers();
  /** @type {Record<string, string>} */
  const props = {};
  const root = {
    dataset: /** @type {Record<string, string|undefined>} */ ({}),
    style: {
      setProperty: (/** @type {string} */ name, /** @type {string} */ value) =>
        (props[name] = value),
    },
    offsetWidth: 0,
  };
  const metas = [new FakeMeta('#ffffff')];
  /** @type {any[]} */
  const dispatched = [];
  const state = /** @type {any} */ ({
    ...initialState,
    theme,
    info: { ...initialState.info, themes },
  });
  const effects = createThemeEffects({
    root: /** @type {any} */ (root),
    doc: /** @type {any} */ ({ querySelectorAll: () => metas }),
    getState: () => state,
    dispatch: (action) => dispatched.push(action),
    timers: fake.timers,
    random: () => 0,
  });
  return { fake, props, root, metas, dispatched, effects };
}

describe('createThemeEffects', () => {
  it('sets the length of the wake effect', () => {
    const { props } = setup();
    assert.equal(props['--wake-ms'], `${WAKE_EFFECT_MS}ms`);
  });

  const shows = {
    'a theme': { theme: 'jarvis', want: 'jarvis' },
    'the built in look': { theme: null, want: 'default' },
  };
  for (const [name, { theme, want }] of Object.entries(shows)) {
    it(`shows ${name}`, { concurrency: true }, () => {
      const { root, dispatched, effects } = setup();
      effects.show(theme);
      assert.equal(root.dataset.theme, want);
      assert.deepEqual(dispatched.at(-1), { type: 'theme/changed', theme: want });
    });
  }

  it('answers its wake word, then ends the effect', () => {
    const { root, dispatched, fake, effects } = setup();
    effects.answerWake('hey Jarvis, status');
    assert.equal(root.dataset.summoned, '');
    assert.deepEqual(dispatched.at(-1), { type: 'ui/wake', reply: 'At your service' });
    assert.equal(
      fake.fire(() => true),
      WAKE_EFFECT_MS,
    );
    assert.equal(root.dataset.summoned, undefined);
    assert.deepEqual(dispatched.at(-1), { type: 'ui/wake', reply: null });
  });

  it('ignores a prompt without the wake word', () => {
    const { root, dispatched, fake, effects } = setup();
    effects.answerWake('status');
    assert.equal(root.dataset.summoned, undefined);
    assert.deepEqual(dispatched, []);
    assert.equal(fake.pending().length, 0);
  });

  it('a second call restarts the clock', () => {
    const { fake, effects } = setup();
    effects.answerWake('jarvis');
    effects.answerWake('jarvis');
    assert.equal(fake.pending().length, 1);
  });

  it('showing a theme ends a running wake effect', () => {
    const { root, dispatched, fake, effects } = setup();
    effects.answerWake('jarvis');
    effects.show('default');
    assert.equal(root.dataset.summoned, undefined);
    assert.equal(fake.pending().length, 0);
    assert.deepEqual(dispatched.at(-2), { type: 'ui/wake', reply: null });
  });

  it('colors the browser chrome and restores the base color', () => {
    const { metas, effects } = setup();
    effects.syncColor();
    assert.equal(metas[0].content, '#001122');
    assert.equal(metas[0].dataset.base, '#ffffff');
  });

  it('keeps the base color when the theme has none', () => {
    const { metas, effects } = setup({ themes: [{ ...JARVIS, themeColor: undefined }] });
    effects.syncColor();
    assert.equal(metas[0].content, '#ffffff');
  });
});
