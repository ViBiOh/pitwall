/** @typedef {{tag: string, attrs: Record<string, string>, children: FakeNode[]}} FakeElement */
/** @typedef {FakeElement | {text: string}} FakeNode */

/**
 * @returns {import('../../../src/web/js/lib/markdown-dom.js').DocLike}
 */
export function createFakeDoc() {
  return {
    createElement(tag) {
      /** @type {FakeElement} */
      const node = {
        tag,
        attrs: {},
        children: [],
      };
      return Object.assign(node, {
        setAttribute(/** @type {string} */ name, /** @type {string} */ value) {
          node.attrs[name] = value;
        },
        appendChild(/** @type {FakeNode} */ child) {
          node.children.push(child);
        },
      });
    },
    createTextNode: (text) => ({ text }),
  };
}

/**
 * @param {any} node
 * @returns {FakeElement[]}
 */
export function elementsOf(node) {
  if (!node || !('tag' in node)) {
    return [];
  }
  return [node, ...node.children.flatMap(elementsOf)];
}

/**
 * @param {any} node
 * @returns {string}
 */
export function textOf(node) {
  if (!node) {
    return '';
  }
  return 'text' in node ? node.text : node.children.map(textOf).join('');
}
