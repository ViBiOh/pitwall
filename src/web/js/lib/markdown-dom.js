import { hostOf, revealInvisible } from './format.js';
import { highlightNodes } from './highlight.js';

/** @typedef {object} NodeLike */
/** @typedef {NodeLike & {setAttribute(name: string, value: string): void, appendChild(child: NodeLike): unknown}} ElementLike */
/** @typedef {{createElement(tag: string): ElementLike, createTextNode(text: string): NodeLike}} DocLike */
/** @typedef {import('./markdown.js').Block} Block */
/** @typedef {import('./markdown-inline.js').Inline} Inline */
/** @typedef {Extract<Block, {type: 'code'}>} CodeBlock */
/** @typedef {{decorateCode?: (head: ElementLike, block: CodeBlock) => void}} RenderOptions */

const ALLOWED_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'pre',
  'code',
  'blockquote',
  'ul',
  'ol',
  'li',
  'div',
  'span',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'hr',
  'strong',
  'em',
  'del',
  'a',
  'br',
]);

const ALLOWED_ATTRIBUTES = new Set([
  'class',
  'href',
  'target',
  'rel',
  'start',
  'role',
  'aria-checked',
]);

/**
 * @param {DocLike} doc
 * @param {string} tag
 * @param {Record<string, string>} attrs
 * @param {(NodeLike|null)[]} children
 * @returns {ElementLike}
 */
function element(doc, tag, attrs, children) {
  if (!ALLOWED_TAGS.has(tag)) {
    throw new Error(`markdown tag not allowed: ${tag}`);
  }
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (!ALLOWED_ATTRIBUTES.has(name)) {
      throw new Error(`markdown attribute not allowed: ${name}`);
    }
    node.setAttribute(name, value);
  }
  for (const child of children) {
    if (child !== null) {
      node.appendChild(child);
    }
  }
  return node;
}

/**
 * @param {Inline[]} inlines
 * @returns {string}
 */
function plainText(inlines) {
  return inlines
    .map((inline) => {
      if (inline.type === 'text' || inline.type === 'inlineCode') {
        return inline.value;
      }
      return inline.type === 'br' ? ' ' : plainText(inline.children);
    })
    .join('');
}

/**
 * A link whose label says something other than where it goes shows the real host beside it.
 * @param {string} label
 * @param {string} href
 * @returns {string|null} the host to show
 */
function hostToShow(label, href) {
  const host = hostOf(href);
  const shown = label.trim().toLowerCase();
  if (host === null || shown === href.toLowerCase() || shown === host.toLowerCase()) {
    return null;
  }
  return host;
}

/**
 * @param {DocLike} doc
 * @param {Inline[]} inlines
 * @returns {NodeLike[]}
 */
function renderInlines(doc, inlines) {
  return inlines.map((inline) => renderInline(doc, inline));
}

/**
 * @param {DocLike} doc
 * @param {Inline} inline
 * @returns {NodeLike}
 */
function renderInline(doc, inline) {
  switch (inline.type) {
    case 'text':
      return doc.createTextNode(revealInvisible(inline.value));
    case 'br':
      return element(doc, 'br', {}, []);
    case 'inlineCode':
      return element(doc, 'code', {}, [doc.createTextNode(revealInvisible(inline.value))]);
    case 'link': {
      const children = renderInlines(doc, inline.children);
      const host = hostToShow(plainText(inline.children), inline.href);
      if (host !== null) {
        children.push(
          element(doc, 'span', { class: 'link-host' }, [
            doc.createTextNode(` ↗ ${revealInvisible(host)}`),
          ]),
        );
      }
      return element(
        doc,
        'a',
        { href: inline.href, target: '_blank', rel: 'noopener noreferrer' },
        children,
      );
    }
    default:
      return element(doc, inline.type, {}, renderInlines(doc, inline.children));
  }
}

/**
 * @param {DocLike} doc
 * @param {Block} block
 * @param {RenderOptions} options
 * @returns {NodeLike}
 */
function renderBlock(doc, block, options) {
  switch (block.type) {
    case 'heading':
      return element(doc, `h${block.level}`, {}, renderInlines(doc, block.children));
    case 'paragraph':
      return element(doc, 'p', {}, renderInlines(doc, block.children));
    case 'hr':
      return element(doc, 'hr', {}, []);
    case 'blockquote':
      return element(
        doc,
        'blockquote',
        {},
        block.children.map((child) => renderBlock(doc, child, options)),
      );
    case 'code': {
      const head = element(doc, 'div', { class: 'code-head' }, [
        element(doc, 'span', { class: 'code-lang' }, [
          doc.createTextNode(revealInvisible(block.lang)),
        ]),
      ]);
      options.decorateCode?.(head, block);
      const code = element(doc, 'code', {}, highlightNodes(doc, block.text, block.lang));
      return element(doc, 'div', { class: 'code-block' }, [head, element(doc, 'pre', {}, [code])]);
    }
    case 'list': {
      /** @type {Record<string, string>} */
      const attrs = block.ordered && block.start !== 1 ? { start: String(block.start) } : {};
      const items = block.items.map((item) => {
        const children = item.children.map((child) => renderBlock(doc, child, options));
        if (item.checked !== null) {
          const box = element(
            doc,
            'span',
            { class: 'task-box', role: 'checkbox', 'aria-checked': String(item.checked) },
            [doc.createTextNode(item.checked ? '☑' : '☐')],
          );
          children.unshift(box);
        }
        return element(doc, 'li', item.checked === null ? {} : { class: 'task' }, children);
      });
      return element(doc, block.ordered ? 'ol' : 'ul', attrs, items);
    }
    case 'table': {
      const cell = (
        /** @type {'th'|'td'} */ tag,
        /** @type {Inline[]} */ inlines,
        /** @type {number} */ col,
      ) => {
        const align = block.align[col];
        return element(
          doc,
          tag,
          align ? { class: `align-${align}` } : {},
          renderInlines(doc, inlines),
        );
      };
      const head = element(doc, 'thead', {}, [
        element(
          doc,
          'tr',
          {},
          block.head.map((inlines, col) => cell('th', inlines, col)),
        ),
      ]);
      const body = element(
        doc,
        'tbody',
        {},
        block.rows.map((row) =>
          element(
            doc,
            'tr',
            {},
            row.map((inlines, col) => cell('td', inlines, col)),
          ),
        ),
      );
      const table = element(doc, 'table', {}, [head, body]);
      return element(doc, 'div', { class: 'table-wrap' }, [table]);
    }
  }
}

/**
 * @param {Block[]} blocks
 * @param {DocLike} doc
 * @param {RenderOptions} [options]
 * @returns {ElementLike}
 */
export function renderMarkdown(blocks, doc, options = {}) {
  return element(
    doc,
    'div',
    { class: 'md' },
    blocks.map((block) => renderBlock(doc, block, options)),
  );
}
