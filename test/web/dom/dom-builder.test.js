import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, installDom, one } from './dom.js';

installDom();
const { make, reconcile, resetReconcile, setChildren, setCss } =
  await import('../../../src/web/js/ui/dom.js');

beforeEach(() => {
  installDom();
});

describe('make', () => {
  it('builds an element with attributes, properties, listeners and nested children', () => {
    /** @type {string[]} */
    const heard = [];
    const node = make(
      'button',
      {
        type: 'button',
        class: 'a b',
        disabled: true,
        'aria-label': 'Go',
        'data-key': 'k',
        on: { click: () => heard.push('click') },
      },
      'one',
      [2, [null, false, undefined, 'three']],
      make('span', null, 'inner'),
    );
    assert.equal(node.getAttribute('class'), 'a b');
    assert.equal(node.getAttribute('aria-label'), 'Go');
    assert.equal(node.getAttribute('data-key'), 'k');
    assert.equal(/** @type {any} */ (node).disabled, true);
    assert.equal(node.textContent, 'one2threeinner');
    node.dispatchEvent(/** @type {any} */ ({ type: 'click' }));
    assert.deepEqual(heard, ['click']);
  });

  it('skips attributes that are false, null or undefined', () => {
    const node = make('div', { class: 'x', title: undefined, id: null, hidden: false });
    assert.equal(node.hasAttribute('title'), false);
    assert.equal(node.hasAttribute('id'), false);
    assert.equal(node.hasAttribute('hidden'), false);
  });

  it('writes the enumerated attributes as strings, true or false', () => {
    const node = make('input', { spellcheck: false, draggable: true });
    assert.equal(node.getAttribute('spellcheck'), 'false');
    assert.equal(node.getAttribute('draggable'), 'true');
  });

  const refused = new Map([
    ['a script tag', () => make('script')],
    ['an iframe', () => make('iframe')],
    ['a style tag', () => make('style')],
    ['an inline event handler', () => make('div', { onclick: 'x()' })],
    ['an inline style', () => make('div', { style: 'color: red' })],
    ['srcdoc', () => make('div', { srcdoc: '<p>' })],
    ['a javascript link', () => make('a', { href: 'javascript:alert(1)' })],
    ['a data link', () => make('a', { href: 'data:text/html,x' })],
    ['an image from the network', () => make('img', { src: 'https://x.example/a.png' })],
    ['another image of this origin', () => make('img', { src: '/other.svg' })],
  ]);
  for (const [name, build] of refused) {
    it(`refuses ${name}`, () => assert.throws(build));
  }

  it('accepts web links, blob images and the mark of the app', () => {
    assert.doesNotThrow(() => make('a', { href: 'https://example.com/x' }));
    assert.doesNotThrow(() => make('img', { src: 'blob:test/1', alt: '' }));
    assert.doesNotThrow(() => make('img', { src: '/icon.svg', alt: '' }));
  });
});

describe('setChildren and setCss', () => {
  it('replaces every child', () => {
    const node = make('div', null, 'old', make('span'));
    setChildren(node, 'new', null);
    assert.equal(node.textContent, 'new');
    assert.equal(node.childNodes.length, 1);
  });

  it('sets a custom property', () => {
    const node = make('div');
    setCss(node, '--hue', '120');
    assert.equal(/** @type {any} */ (node).cssProperties.get('--hue'), '120');
  });
});

describe('reconcile', () => {
  /** @type {HTMLElement} */
  let list;
  /** @type {string[]} */
  let rendered;
  /** @type {Map<string, string>} */
  let signatures;

  /** @param {string[]} keys */
  const sync = (keys) =>
    reconcile(
      list,
      keys,
      (key) => signatures.get(key) ?? '',
      (key, previous) => {
        rendered.push(key);
        const node = previous ?? make('li');
        node.textContent = `${key}:${signatures.get(key) ?? ''}`;
        return node;
      },
    );
  const order = () => all(list, 'li').map((node) => node.textContent);

  beforeEach(() => {
    list = make('ul');
    rendered = [];
    signatures = new Map([
      ['a', '1'],
      ['b', '1'],
      ['c', '1'],
    ]);
  });

  it('renders every key once, in order', () => {
    sync(['a', 'b', 'c']);
    assert.deepEqual(order(), ['a:1', 'b:1', 'c:1']);
    assert.deepEqual(rendered, ['a', 'b', 'c']);
  });

  it('keeps the nodes whose signature did not change', () => {
    sync(['a', 'b', 'c']);
    const before = all(list, 'li');
    rendered = [];
    sync(['a', 'b', 'c']);
    assert.deepEqual(rendered, []);
    assert.deepEqual(all(list, 'li'), before);
  });

  it('renders only the key whose signature changed and offers its old node', () => {
    sync(['a', 'b', 'c']);
    const [, middle] = all(list, 'li');
    signatures.set('b', '2');
    rendered = [];
    sync(['a', 'b', 'c']);
    assert.deepEqual(rendered, ['b']);
    assert.equal(all(list, 'li')[1], middle);
    assert.deepEqual(order(), ['a:1', 'b:2', 'c:1']);
  });

  it('removes keys that left and adds new ones where they belong', () => {
    sync(['a', 'b', 'c']);
    signatures.set('d', '1');
    sync(['d', 'a', 'c']);
    assert.deepEqual(order(), ['d:1', 'a:1', 'c:1']);
  });

  it('moves nodes without rebuilding them', () => {
    sync(['a', 'b', 'c']);
    const [first, second, third] = all(list, 'li');
    rendered = [];
    sync(['c', 'b', 'a']);
    assert.deepEqual(rendered, []);
    assert.deepEqual(all(list, 'li'), [third, second, first]);
  });

  it('empties the list when no key is left', () => {
    sync(['a', 'b']);
    sync([]);
    assert.deepEqual(order(), []);
  });

  it('starts over after a reset', () => {
    sync(['a']);
    resetReconcile(list);
    assert.deepEqual(order(), []);
    rendered = [];
    sync(['a']);
    assert.deepEqual(rendered, ['a']);
  });

  it('keeps separate lists apart', () => {
    const other = make('ul');
    sync(['a']);
    reconcile(
      other,
      ['a'],
      () => 'x',
      () => make('li', null, 'other'),
    );
    assert.equal(one(other, 'li').textContent, 'other');
    assert.equal(one(list, 'li').textContent, 'a:1');
  });
});
