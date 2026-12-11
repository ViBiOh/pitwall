import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DRAFT_SAVE_MS } from '../../src/web/js/constants.js';
import { createDrafts } from '../../src/web/js/lib/drafts.js';
import { createPreferences } from '../../src/web/js/lib/preferences.js';
import { createFakeTimers } from './helpers/fake-net.js';

/** @param {Record<string, string>} [initial] */
function setup(initial = {}) {
  const store = new Map(Object.entries(initial));
  const prefs = createPreferences({
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  });
  const fake = createFakeTimers();
  /** @type {Record<string, string>} */
  const state = {};
  const drafts = createDrafts({ prefs, getDrafts: () => state, timers: fake.timers });
  return { store, fake, state, drafts };
}

describe('createDrafts', () => {
  it('saves the non empty drafts', () => {
    const { store, state, drafts } = setup();
    state.s1 = 'hello';
    state.s2 = '';
    drafts.save();
    assert.deepEqual(JSON.parse(store.get('pitwall.drafts') ?? ''), { s1: 'hello' });
  });

  it('saves once typing pauses', () => {
    const { store, fake, state, drafts } = setup();
    state.s1 = 'he';
    drafts.changed();
    state.s1 = 'hello';
    drafts.changed();
    assert.equal(store.has('pitwall.drafts'), false);
    assert.equal(fake.pending().length, 1);
    assert.equal(
      fake.fire(() => true),
      DRAFT_SAVE_MS,
    );
    assert.deepEqual(JSON.parse(store.get('pitwall.drafts') ?? ''), { s1: 'hello' });
  });

  it('an explicit save drops the pending one', () => {
    const { fake, drafts } = setup();
    drafts.changed();
    drafts.save();
    assert.equal(fake.pending().length, 0);
  });

  const loads = {
    'nothing stored': { raw: undefined, want: {} },
    'stored drafts': { raw: '{"s1":"hi"}', want: { s1: 'hi' } },
    'a value that is not text is dropped': { raw: '{"s1":"hi","s2":3}', want: { s1: 'hi' } },
    'broken json': { raw: '{', want: {} },
    'a stored string': { raw: '"abc"', want: {} },
    'a stored array': { raw: '["a","b"]', want: {} },
    'a stored null': { raw: 'null', want: {} },
    'a stored number': { raw: '3', want: {} },
  };
  for (const [name, { raw, want }] of Object.entries(loads)) {
    it(`loads: ${name}`, { concurrency: true }, () => {
      const { drafts } = setup(raw === undefined ? {} : { 'pitwall.drafts': raw });
      assert.deepEqual(drafts.load(), want);
    });
  }
});
