import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CLAUDE_HARNESS, PI_HARNESS } from './helpers/server-info.js';

import {
  chosenOffersModes,
  filterChoices,
  indexOfTyped,
  isProjectSearch,
  pickerChoices,
} from '../../src/web/js/lib/picker.js';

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

describe('indexOfTyped', () => {
  const listed = pickerChoices({
    favorites: [{ label: 'Tunnel', path: '/w/tunnel' }],
    defaultCwd: '/w/home',
    known: ['/w/a'],
  });
  const choices = [...listed.favorites, ...listed.recent];

  /** @type {Record<string, [string, number]>} */
  const cases = {
    'a favorite': ['/w/tunnel', 0],
    'the server default': ['/w/home', 1],
    'a recent project': ['/w/a', 2],
    'a typed directory nobody opened': ['/w/new', -1],
    'a listed directory with a trailing slash': ['/w/a/', 2],
    'a listed directory with surrounding spaces': ['  /w/a ', 2],
    'a prefix of a listed directory': ['/w', -1],
    'an empty field': ['', -1],
    'the root': ['/', -1],
  };
  for (const [name, [typed, want]] of Object.entries(cases)) {
    it(name, () => {
      assert.equal(indexOfTyped(choices, typed), want);
    });
  }
});

describe('isProjectSearch', () => {
  /** @type {Record<string, [string, boolean]>} */
  const cases = {
    'a word': ['pit', true],
    'words around spaces': ['  my app ', true],
    'an absolute path': ['/work/app', false],
    'a path from home': ['~/code', false],
    'an empty field': ['', false],
    'only spaces': ['   ', false],
  };
  for (const [name, [query, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(isProjectSearch(query), want));
  }
});

describe('filterChoices', () => {
  const listed = pickerChoices({
    favorites: [{ label: 'Tunnel', path: '/w/infra/tunnel' }],
    defaultCwd: '/w/home',
    known: ['/w/code/pitwall', '/w/code/api'],
  });

  /** @type {Record<string, [string, ReturnType<typeof paths>]>} */
  const cases = {
    'a word of the label': ['pit', { favorites: [], recent: ['/w/code/pitwall'] }],
    'any case': ['TUN', { favorites: ['/w/infra/tunnel'], recent: [] }],
    'a word of the path': ['code', { favorites: [], recent: ['/w/code/pitwall', '/w/code/api'] }],
    'every word must match': ['code api', { favorites: [], recent: ['/w/code/api'] }],
    'nothing matches': ['zzz', { favorites: [], recent: [] }],
    'a typed path lists everything': [
      '/w/code',
      { favorites: ['/w/infra/tunnel'], recent: ['/w/home', '/w/code/pitwall', '/w/code/api'] },
    ],
    'an empty field lists everything': [
      '',
      { favorites: ['/w/infra/tunnel'], recent: ['/w/home', '/w/code/pitwall', '/w/code/api'] },
    ],
  };
  for (const [name, [query, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(paths(filterChoices(listed, query)), want));
  }
});

describe('chosenOffersModes', () => {
  const offered = [CLAUDE_HARNESS, PI_HARNESS];
  /** @type {Record<string, [string, boolean]>} */
  const cases = {
    'a harness with modes': ['claude', true],
    'a harness without': ['pi', false],
    'no harness chosen yet': ['', true],
    'a harness the server does not list': ['other', true],
  };
  for (const [name, [chosen, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(chosenOffersModes(offered, chosen), want));
  }
});
