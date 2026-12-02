import { parseMarkdown } from '../lib/markdown.js';
import { renderMarkdown } from '../lib/markdown-dom.js';
import { copyButton } from './copy-button.js';

/**
 * @param {string} text
 * @returns {Node}
 */
export function renderMd(text) {
  return /** @type {Node} */ (
    /** @type {unknown} */ (
      renderMarkdown(parseMarkdown(text), document, {
        decorateCode: (head, code) => head.appendChild(copyButton(code, 'Copy code')),
      })
    )
  );
}
