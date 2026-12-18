import { ICON_SMALL } from '../constants.js';
import { parseMarkdown } from '../lib/markdown.js';
import { renderMarkdown } from '../lib/markdown-dom.js';
import { copyButton } from './copy-button.js';
import { make } from './dom.js';
import { icon } from './icons.js';

/** @typedef {(command: string) => void} RunCommand */

// `console` blocks mix the prompt with the output, so only plain scripts are offered
const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'shellscript']);

/** @type {WeakMap<Node, string[]>} */
const rendered = new WeakMap();

/**
 * @param {string} command
 * @param {RunCommand} onRun
 * @returns {HTMLElement}
 */
function runButton(command, onRun) {
  const label = 'Put in the message box as a ! command';
  return make(
    'button',
    {
      type: 'button',
      class: 'icon-button small code-run',
      'aria-label': label,
      title: label,
      on: { click: () => onRun(command) },
    },
    icon('terminal', ICON_SMALL),
  );
}

/**
 * @param {import('../lib/markdown.js').Block[]} blocks
 * @param {RunCommand|null} onRun
 * @returns {HTMLElement}
 */
function renderBlocks(blocks, onRun) {
  return /** @type {HTMLElement} */ (
    /** @type {unknown} */ (
      renderMarkdown(blocks, document, {
        decorateCode: (head, block) => {
          // A fence still open may be a command half streamed
          if (onRun !== null && block.closed && SHELL_LANGS.has(block.lang.toLowerCase())) {
            head.appendChild(runButton(block.text, onRun));
          }
          head.appendChild(copyButton(block.text, 'Copy code'));
        },
      })
    )
  );
}

/**
 * @param {string} text
 * @param {Node|null} [previous] a node this function returned for an earlier text: the blocks that
 *   did not change keep their elements, which keeps a selection or a pressed button inside them
 * @param {RunCommand|null} [onRun] given where a shell code block may be offered as a ! command
 * @returns {Node}
 */
export function renderMd(text, previous = null, onRun = null) {
  const blocks = parseMarkdown(text);
  const keys = blocks.map((block) => JSON.stringify(block));
  const before = previous === null ? undefined : rendered.get(previous);
  if (previous === null || before === undefined) {
    const node = renderBlocks(blocks, onRun);
    rendered.set(node, keys);
    return node;
  }
  const children = Array.from(previous.childNodes);
  keys.forEach((key, index) => {
    if (before[index] === key && children[index] !== undefined) {
      return;
    }
    const fresh = renderBlocks([blocks[index]], onRun).firstChild;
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
