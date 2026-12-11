import { parseMarkdown } from '../lib/markdown.js';
import { renderMarkdown } from '../lib/markdown-dom.js';
import { copyButton } from './copy-button.js';

/** @type {WeakMap<Node, string[]>} */
const rendered = new WeakMap();

/**
 * @param {import('../lib/markdown.js').Block[]} blocks
 * @returns {HTMLElement}
 */
function renderBlocks(blocks) {
  return /** @type {HTMLElement} */ (
    /** @type {unknown} */ (
      renderMarkdown(blocks, document, {
        decorateCode: (head, code) => head.appendChild(copyButton(code, 'Copy code')),
      })
    )
  );
}

/**
 * @param {string} text
 * @param {Node|null} [previous] a node this function returned for an earlier text: the blocks that
 *   did not change keep their elements, which keeps a selection or a pressed button inside them
 * @returns {Node}
 */
export function renderMd(text, previous = null) {
  const blocks = parseMarkdown(text);
  const keys = blocks.map((block) => JSON.stringify(block));
  const before = previous === null ? undefined : rendered.get(previous);
  if (previous === null || before === undefined) {
    const node = renderBlocks(blocks);
    rendered.set(node, keys);
    return node;
  }
  const children = Array.from(previous.childNodes);
  keys.forEach((key, index) => {
    if (before[index] === key && children[index] !== undefined) {
      return;
    }
    const fresh = renderBlocks([blocks[index]]).firstChild;
    if (fresh === null) {
      return;
    }
    if (children[index] === undefined) {
      previous.appendChild(fresh);
    } else {
      previous.insertBefore(fresh, children[index]);
      previous.removeChild(children[index]);
    }
  });
  for (const stale of children.slice(keys.length)) {
    previous.removeChild(stale);
  }
  rendered.set(previous, keys);
  return previous;
}
