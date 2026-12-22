import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createBrowserPreferences, createPreferences } from '../../src/web/js/lib/preferences.js';

/**
 * @param {{get?: boolean, set?: boolean, remove?: boolean}} [broken]
 */
function fakeStorage(broken = {}) {
  /** @type {Map<string, string>} */
  const data = new Map();
  const fail = () => {
    throw new Error('storage unavailable');
  };
  return {
    data,
    storage: {
      getItem: (/** @type {string} */ key) => (broken.get ? fail() : (data.get(key) ?? null)),
      setItem: (/** @type {string} */ key, /** @type {string} */ value) =>
        broken.set ? fail() : void data.set(key, value),
      removeItem: (/** @type {string} */ key) => (broken.remove ? fail() : void data.delete(key)),
    },
  };
}

describe('preferences', () => {
  it('reads and writes through the storage', () => {
    const { storage, data } = fakeStorage();
    const prefs = createPreferences(storage);
    assert.equal(prefs.read('k'), null);
    prefs.write('k', 'v');
    assert.equal(data.get('k'), 'v');
    assert.equal(prefs.read('k'), 'v');
    prefs.remove('k');
    assert.equal(data.has('k'), false);
    assert.equal(prefs.read('k'), null);
  });

  it('keeps a value in memory when the storage refuses writes', () => {
    const prefs = createPreferences(fakeStorage({ set: true }).storage);
    prefs.write('k', 'v');
    assert.equal(prefs.read('k'), 'v');
    prefs.remove('k');
    assert.equal(prefs.read('k'), null);
  });

  it('prefers the memory copy of a key whose write failed over a stale stored one', () => {
    const { storage, data } = fakeStorage({ set: true });
    data.set('k', 'stale');
    const prefs = createPreferences(storage);
    prefs.write('k', 'fresh');
    assert.equal(prefs.read('k'), 'fresh');
  });

  it('falls back to memory when reads throw', () => {
    const { storage } = fakeStorage({ get: true });
    const prefs = createPreferences(storage);
    prefs.write('k', 'v');
    assert.equal(prefs.read('k'), 'v');
    assert.equal(prefs.read('other'), null);
  });

  it('returns to the storage once a write succeeds', () => {
    let failing = true;
    const { storage, data } = fakeStorage();
    const prefs = createPreferences({
      ...storage,
      setItem: (key, value) => {
        if (failing) {
          throw new Error('full');
        }
        storage.setItem(key, value);
      },
    });
    prefs.write('k', 'first');
    failing = false;
    prefs.write('k', 'second');
    data.set('k', 'changed elsewhere');
    assert.equal(prefs.read('k'), 'changed elsewhere');
  });

  it('removes even when the storage throws', () => {
    const prefs = createPreferences(fakeStorage({ remove: true }).storage);
    prefs.write('k', 'v');
    assert.doesNotThrow(() => prefs.remove('k'));
  });
});

describe('browser preferences', () => {
  it('reads the storage through the getter on every access', () => {
    const { storage, data } = fakeStorage();
    const prefs = createBrowserPreferences(() => storage);
    prefs.write('k', 'v');
    assert.equal(data.get('k'), 'v');
    assert.equal(prefs.read('k'), 'v');
    prefs.remove('k');
    assert.equal(data.has('k'), false);
  });

  it('falls back to memory when the storage global cannot be read', () => {
    const prefs = createBrowserPreferences(() => {
      throw new Error('blocked');
    });
    prefs.write('k', 'v');
    assert.equal(prefs.read('k'), 'v');
    assert.doesNotThrow(() => prefs.remove('k'));
  });
});
