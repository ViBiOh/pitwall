import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { installDom } from './dom.js';

installDom();
const { renderMd } = await import('../../../src/web/js/ui/md.js');

/**
 * @param {any} node
 * @returns {string}
 */
function shape(node) {
  if (node.tagName === undefined) {
    return node.textContent;
  }
  return `<${node.tagName} ${node.className}>${node.childNodes.map(shape).join('')}</${node.tagName}>`;
}

beforeEach(() => {
  installDom();
});

describe('renderMd with a previous render', () => {
  const texts = {
    'paragraphs growing': 'one\n\ntwo\n\nthree',
    'a code block closing': 'intro\n\n```js\nlet a = 1;\nlet b = 2;\n```\n\nafter',
    'a list then a table': '- a\n- b\n\n| x | y |\n| - | - |\n| 1 | 2 |\n\nend',
    'a heading turning into a paragraph': '# title\n\ntext',
  };

  for (const [name, text] of Object.entries(texts)) {
    it(`gives what a fresh render gives for ${name}, at every length`, () => {
      /** @type {any} */
      let node = null;
      for (let end = 0; end <= text.length; end++) {
        node = renderMd(text.slice(0, end), node);
        assert.equal(shape(node), shape(renderMd(text.slice(0, end))));
      }
    });
  }

  it('shrinks to fewer blocks', () => {
    const node = renderMd('a\n\nb\n\nc');
    renderMd('a', node);
    assert.equal(shape(node), shape(renderMd('a')));
  });
});
