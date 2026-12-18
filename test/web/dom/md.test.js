import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, installDom } from './dom.js';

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
    'a shell block closing': 'intro\n\n```bash\nls -la\n```\n\nafter',
    'a list then a table': '- a\n- b\n\n| x | y |\n| - | - |\n| 1 | 2 |\n\nend',
    'a heading turning into a paragraph': '# title\n\ntext',
  };

  for (const [name, text] of Object.entries(texts)) {
    it(`gives what a fresh render gives for ${name}, at every length`, () => {
      /** @type {any} */
      let node = null;
      for (let end = 0; end <= text.length; end++) {
        node = renderMd(text.slice(0, end), node, () => {});
        assert.equal(shape(node), shape(renderMd(text.slice(0, end), null, () => {})));
      }
    });
  }

  it('shrinks to fewer blocks', () => {
    const node = renderMd('a\n\nb\n\nc');
    renderMd('a', node);
    assert.equal(shape(node), shape(renderMd('a')));
  });
});

describe('renderMd shell code blocks', () => {
  /** @type {Record<string, {text: string, offered: string|null}>} */
  const cases = {
    'a bash block': { text: '```bash\nls -la\n```', offered: 'ls -la' },
    'an sh block': { text: '```sh\nmake\n```', offered: 'make' },
    'a Bash block': { text: '```Bash\npwd\n```', offered: 'pwd' },
    'a zsh block of two lines': { text: '```zsh\ncd /tmp\nls\n```', offered: 'cd /tmp\nls' },
    'a shell block in a list': {
      text: '1. run\n\n   ```shell\n   git status\n   ```',
      offered: 'git status',
    },
    'a bash block still streaming': { text: '```bash\nrm -rf bu', offered: null },
    'a console block': { text: '```console\n$ ls\nfile\n```', offered: null },
    'a js block': { text: '```js\nx()\n```', offered: null },
  };

  for (const [name, { text, offered }] of Object.entries(cases)) {
    it(`offers ${offered === null ? 'nothing' : 'the command'} for ${name}`, () => {
      /** @type {string[]} */
      const commands = [];
      const buttons = all(
        renderMd(text, null, (command) => commands.push(command)),
        '.code-run',
      );
      for (const button of buttons) {
        button.click();
      }
      assert.deepEqual(commands, offered === null ? [] : [offered]);
      assert.equal(buttons.length, commands.length);
    });
  }

  it('offers nothing where no command can be taken', () => {
    assert.deepEqual(all(renderMd('```bash\nls\n```'), '.code-run'), []);
  });
});
