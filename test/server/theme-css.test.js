import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cssBlock, cssValue, isBalanced, keyframesCss } from '../../src/server/theme-css.js';

test('isBalanced accepts closed quotes, parentheses and brackets and refuses the rest', () => {
  const cases = {
    'plain text': ['red', true],
    'a function': ['rgb(1, 2, 3)', true],
    nested: ['url("a(b.svg") [x(y)]', true],
    'a parenthesis inside a quote': ['"("', true],
    'an open parenthesis': ['rgb(1, 2', false],
    'a stray closer': ['a)', false],
    'crossed closers': ['(a]', false],
    'an open quote': ['"abc', false],
    'a closer of the wrong kind': ['[a)', false],
  };
  for (const [name, [text, expected]] of Object.entries(cases)) {
    assert.equal(isBalanced(String(text)), expected, name);
  }
});

test('cssValue joins a list with commas and takes a lone string as it is', () => {
  assert.equal(cssValue('x', 'red'), 'red');
  assert.equal(cssValue('x', ['url(a.svg)', 'blue']), 'url(a.svg), blue');
});

test('cssValue refuses what could leave its declaration', () => {
  const cases = {
    'a closing brace': 'red}',
    'a semicolon': 'red; color: blue',
    'a backslash': 'red\\',
    'a comment': '/* x */',
    'an unbalanced parenthesis': 'rgb(1',
    'blank text': '  ',
    'an empty list': [],
    'a number': 3,
    'a list with a number': ['red', 3],
  };
  for (const [name, value] of Object.entries(cases)) {
    assert.throws(() => cssValue('theme style', value), /^Error: theme style: a value is/, name);
  }
});

test('cssBlock writes declarations and nested rules with the given indent', () => {
  const style = {
    color: 'red',
    '--accent': ['a', 'b'],
    '.card:hover': { opacity: '0.5' },
    '@media (min-width: 600px)': { '.card': { margin: '0' } },
  };
  assert.deepEqual(cssBlock('t', style, '  '), [
    '  color: red;',
    '  --accent: a, b;',
    '  .card:hover {',
    '    opacity: 0.5;',
    '  }',
    '  @media (min-width: 600px) {',
    '    .card {',
    '      margin: 0;',
    '    }',
    '  }',
  ]);
});

test('cssBlock refuses what is not a plain declaration or rule', () => {
  const cases = {
    'a style that is not an object': ['red', /t: not an object/],
    'a property that is not a name': [{ 'Color:': 'red' }, /t Color:: not a property name/],
    'a selector that breaks out': [{ 'a } b': { color: 'red' } }, /not a selector/],
    'an unbalanced selector': [{ 'a[href': { color: 'red' } }, /not a selector/],
    'an at rule outside the allowed ones': [{ '@import x': { color: 'red' } }, /not a selector/],
    'a value that breaks out': [{ color: 'red;}' }, /t color: a value is/],
  };
  for (const [name, [style, message]] of Object.entries(cases)) {
    assert.throws(() => cssBlock('t', style, ''), /** @type {RegExp} */ (message), name);
  }
});

test('keyframesCss writes one rule per name and remembers the names', () => {
  const taken = new Set(['other']);
  assert.deepEqual(keyframesCss('t', { pulse: { from: { opacity: '0' } } }, taken), [
    '@keyframes pulse {',
    '  from {',
    '    opacity: 0;',
    '  }',
    '}',
  ]);
  assert.deepEqual([...taken], ['other', 'pulse']);
});

test('keyframesCss refuses a name that is bad or already taken, and a value that is not an object', () => {
  assert.deepEqual(keyframesCss('t', undefined, new Set()), []);
  assert.throws(() => keyframesCss('t', [], new Set()), /t keyframes: not an object/);
  assert.throws(() => keyframesCss('t', { Pulse: {} }, new Set()), /not a lowercase name unique/);
  assert.throws(
    () => keyframesCss('t', { pulse: {} }, new Set(['pulse'])),
    /not a lowercase name unique/,
  );
});
