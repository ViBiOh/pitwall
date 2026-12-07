import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { COMMAND_MENU_MAX } from '../../src/web/js/constants.js';
import {
  commandQuery,
  completeCommand,
  matchCommands,
  shellCommandOf,
  steerMenu,
} from '../../src/web/js/lib/commands.js';

/** @param {string} name @param {string} [description] */
const skill = (name, description = '') => ({ name, description, argumentHint: '' });

const SKILLS = [
  skill('code-review', 'Review the diff for bugs'),
  skill('deploy', 'Ship to production'),
  skill('review', 'Review a pull request'),
  skill('simplify', 'Clean up the code'),
];

describe('shellCommandOf', () => {
  const cases = {
    'a command': { text: '!ls -la', want: 'ls -la' },
    'spaces around it': { text: '!  make test \n', want: 'make test' },
    'a lone mark': { text: '!', want: '' },
    'a message': { text: 'ls', want: null },
    'a space first': { text: ' !ls', want: null },
    'a mark later': { text: 'say !hi', want: null },
    'an empty message': { text: '', want: null },
  };
  for (const [name, { text, want }] of Object.entries(cases)) {
    it(name, () => {
      assert.equal(shellCommandOf(text), want);
    });
  }
});

describe('commandQuery', () => {
  const cases = {
    'a lone slash': { text: '/', caret: 1, want: '' },
    'a partial name': { text: '/rev', caret: 4, want: 'rev' },
    'the caret inside the name': { text: '/review', caret: 3, want: 're' },
    'after a space': { text: '/review ', caret: 8, want: null },
    'the caret in the arguments': { text: '/review main', caret: 10, want: null },
    'no slash first': { text: 'see /review', caret: 11, want: null },
    'the caret before the slash': { text: '/review', caret: 0, want: null },
    'an empty message': { text: '', caret: 0, want: null },
  };
  for (const [name, { text, caret, want }] of Object.entries(cases)) {
    it(name, () => {
      assert.equal(commandQuery(text, caret), want);
    });
  }
});

describe('matchCommands', () => {
  /** @param {string} query */
  const names = (query) => matchCommands(SKILLS, query).map((match) => match.skill.name);

  it('lists every skill for an empty query', () => {
    assert.deepEqual(names(''), ['code-review', 'deploy', 'review', 'simplify']);
  });

  it('ranks a name that starts with the query, then one that holds it, then a description', () => {
    assert.deepEqual(names('rev'), ['review', 'code-review']);
    assert.deepEqual(names('code'), ['code-review', 'simplify']);
    assert.deepEqual(names('PROD'), ['deploy']);
    assert.deepEqual(names('nothing'), []);
  });

  it('says where the query was found', () => {
    const [first, second] = matchCommands(SKILLS, 'Rev');
    assert.deepEqual(
      { field: first.field, start: first.start, end: first.end },
      { field: 'name', start: 0, end: 3 },
    );
    assert.deepEqual(
      { field: second.field, start: second.start, end: second.end },
      { field: 'name', start: 5, end: 8 },
    );
    const [described] = matchCommands(SKILLS, 'production');
    assert.deepEqual(
      { field: described.field, start: described.start, end: described.end },
      { field: 'description', start: 8, end: 18 },
    );
  });

  it(`keeps at most ${COMMAND_MENU_MAX} rows`, () => {
    const many = Array.from({ length: COMMAND_MENU_MAX + 5 }, (_slot, i) => skill(`s${i}`));
    assert.equal(matchCommands(many, '').length, COMMAND_MENU_MAX);
  });
});

describe('completeCommand', () => {
  const cases = {
    'a partial name': { text: '/rev', want: { text: '/review ', caret: 8 } },
    'arguments already typed': { text: '/rev main', want: { text: '/review main', caret: 8 } },
    'a second line': { text: '/r\nmore', want: { text: '/review\nmore', caret: 8 } },
  };
  for (const [name, { text, want }] of Object.entries(cases)) {
    it(name, () => {
      assert.deepEqual(completeCommand(text, 'review'), want);
    });
  }
});

describe('steerMenu', () => {
  const plain = {
    key: '',
    shiftKey: false,
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
  };
  /** @type {Record<string, {input: Partial<typeof plain>, current?: string|null, want: unknown}>} */
  const cases = {
    'down moves forward': { input: { key: 'ArrowDown' }, want: { type: 'move', step: 1 } },
    'up moves back': { input: { key: 'ArrowUp' }, want: { type: 'move', step: -1 } },
    'escape dismisses': { input: { key: 'Escape' }, want: { type: 'dismiss' } },
    'enter picks the highlighted command': {
      input: { key: 'Enter' },
      want: { type: 'pick', name: 'deploy' },
    },
    'tab picks the highlighted command': {
      input: { key: 'Tab' },
      want: { type: 'pick', name: 'deploy' },
    },
    'shift enter is left alone': { input: { key: 'Enter', shiftKey: true }, want: null },
    'enter without a highlighted command is left alone': {
      input: { key: 'Enter' },
      current: null,
      want: null,
    },
    'a letter is left alone': { input: { key: 'a' }, want: null },
    'a composition is left alone': { input: { key: 'ArrowDown', isComposing: true }, want: null },
    'ctrl is left alone': { input: { key: 'ArrowDown', ctrlKey: true }, want: null },
    'meta is left alone': { input: { key: 'Escape', metaKey: true }, want: null },
    'alt is left alone': { input: { key: 'Enter', altKey: true }, want: null },
  };
  for (const [name, { input, current = 'deploy', want }] of Object.entries(cases)) {
    it(name, { concurrency: true }, () => {
      assert.deepEqual(steerMenu({ ...plain, ...input }, current), want);
    });
  }
});
