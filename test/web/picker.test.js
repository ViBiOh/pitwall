import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isUnlistedDirectory, pickerChoices } from '../../src/web/js/lib/picker.js';

/** @param {ReturnType<typeof pickerChoices>} choices */
const paths = (choices) => ({
  favorites: choices.favorites.map((choice) => choice.path),
  recent: choices.recent.map((choice) => choice.path),
});

describe('pickerChoices', () => {
  const favorites = [
    { label: 'Tunnel', path: '/w/tunnel' },
    { label: 'Source', path: '/w/source' },
  ];

  /** @type {Record<string, {input: Parameters<typeof pickerChoices>[0], want: ReturnType<typeof paths>}>} */
  const cases = {
    'favorites come first, the default leads the recent projects': {
      input: { favorites, defaultCwd: '/w/home', known: ['/w/a', '/w/b'] },
      want: { favorites: ['/w/tunnel', '/w/source'], recent: ['/w/home', '/w/a', '/w/b'] },
    },
    'a favorite is not repeated among the recent projects': {
      input: { favorites, defaultCwd: '/w/tunnel', known: ['/w/source', '/w/a'] },
      want: { favorites: ['/w/tunnel', '/w/source'], recent: ['/w/a'] },
    },
    'a repeated directory is listed once': {
      input: { favorites: [], defaultCwd: '/w/a', known: ['/w/a', '/w/b', '/w/b'] },
      want: { favorites: [], recent: ['/w/a', '/w/b'] },
    },
    'the first label of a repeated favorite wins': {
      input: {
        favorites: [
          { label: 'One', path: '/w/x' },
          { label: 'Two', path: '/w/x' },
        ],
        defaultCwd: '/w/x',
        known: [],
      },
      want: { favorites: ['/w/x'], recent: [] },
    },
    'no default and nothing known': {
      input: { favorites: [], defaultCwd: '', known: [] },
      want: { favorites: [], recent: [] },
    },
  };
  for (const [name, { input, want }] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(paths(pickerChoices(input)), want));
  }

  it('keeps favorite labels and names recent projects by their directory', () => {
    const { favorites: listed, recent } = pickerChoices({
      favorites: [{ label: 'Tunnel', path: '/w/tunnel' }],
      defaultCwd: '/w/home',
      known: ['/a/app', '/b/app'],
    });
    assert.deepEqual(listed, [{ path: '/w/tunnel', label: 'Tunnel', isDefault: false }]);
    assert.deepEqual(recent, [
      { path: '/w/home', label: 'home', isDefault: true },
      { path: '/a/app', label: 'a/app', isDefault: false },
      { path: '/b/app', label: 'b/app', isDefault: false },
    ]);
  });

  it('flags a favorite that is the server default', () => {
    const { favorites: listed } = pickerChoices({
      favorites: [{ label: 'Tunnel', path: '/w/tunnel' }],
      defaultCwd: '/w/tunnel',
      known: [],
    });
    assert.equal(listed[0].isDefault, true);
  });
});

describe('isUnlistedDirectory', () => {
  const listed = pickerChoices({
    favorites: [{ label: 'Tunnel', path: '/w/tunnel' }],
    defaultCwd: '/w/home',
    known: ['/w/a'],
  });

  /** @type {Record<string, [string, boolean]>} */
  const cases = {
    'a favorite': ['/w/tunnel', false],
    'a recent project': ['/w/a', false],
    'the server default': ['/w/home', false],
    'a typed directory nobody opened': ['/w/new', true],
    'a listed directory with a trailing slash': ['/w/a/', false],
    'a listed directory with surrounding spaces': ['  /w/a ', false],
    'a prefix of a listed directory': ['/w', true],
    'an empty field': ['', false],
    'only spaces': ['   ', false],
    'the root': ['/', true],
  };
  for (const [name, [typed, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(isUnlistedDirectory(typed, listed), want));
  }
});
