import { safeHref } from '../lib/format.js';

const TAGS = new Set(
  (
    'div span p a button input textarea select option label form details summary pre code ' +
    'h1 h2 h3 h4 h5 h6 ul ol li blockquote table thead tbody tr th td hr br strong em del ' +
    'nav aside main header section footer img progress'
  ).split(' '),
);
const ATTRIBUTES = new Set(
  (
    'class id title type role name value placeholder disabled checked open for tabindex href ' +
    'target rel autocomplete rows spellcheck draggable contenteditable colspan start hidden maxlength ' +
    'src alt accept multiple max'
  ).split(' '),
);
// The only address an image may load besides a blob: the app's own mark, which the CSP allows
const APP_IMAGE = '/icon.svg';
const ENUMERATED = new Set(['spellcheck', 'draggable', 'contenteditable']);
const PROPERTIES = new Set(['value', 'checked', 'disabled', 'open', 'hidden']);

/** @typedef {Node|string|number|null|undefined|false|ChildList} Child */
/** @typedef {Child[]} ChildList */
/** @typedef {Record<string, unknown> & {on?: Record<string, EventListener>}} Props */

/**
 * @param {string} tag
 * @param {Props|null} [props]
 * @param {...Child} children
 * @returns {HTMLElement}
 */
export function make(tag, props, ...children) {
  if (!TAGS.has(tag)) {
    throw new Error(`tag not allowed: ${tag}`);
  }
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (name === 'on') {
      for (const [type, listener] of Object.entries(
        /** @type {Record<string, EventListener>} */ (value),
      )) {
        node.addEventListener(type, listener);
      }
      continue;
    }
    if (value === undefined || value === null || (value === false && !ENUMERATED.has(name))) {
      continue;
    }
    if (!ATTRIBUTES.has(name) && !name.startsWith('aria-') && !name.startsWith('data-')) {
      throw new Error(`attribute not allowed: ${name}`);
    }
    if (ENUMERATED.has(name) && typeof value === 'boolean') {
      node.setAttribute(name, String(value));
      continue;
    }
    if (name === 'href' && safeHref(String(value)) === null) {
      throw new Error('unsafe href');
    }
    if (name === 'src' && !String(value).startsWith('blob:') && value !== APP_IMAGE) {
      throw new Error('unsafe src');
    }
    if (PROPERTIES.has(name)) {
      Reflect.set(node, name, value);
    } else {
      node.setAttribute(name, value === true ? '' : String(value));
    }
  }
  append(node, children);
  return node;
}

/**
 * @param {Node} parent
 * @param {ChildList} children
 */
function append(parent, children) {
  for (const child of children) {
    if (Array.isArray(child)) {
      append(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else if (child !== null && child !== undefined && child !== false) {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

/**
 * @param {Node} node
 * @param {...Child} children
 */
export function setChildren(node, ...children) {
  node.textContent = '';
  append(node, children);
}

/**
 * @param {HTMLElement} node
 * @param {string} name
 * @param {string} value
 */
export function setCss(node, name, value) {
  node.style.setProperty(name, value);
}

/** @type {WeakMap<Element, Map<string, {sig: string|number, node: Node}>>} */
const registries = new WeakMap();

/**
 * @param {Element} container
 * @param {string[]} keys
 * @param {(key: string) => string|number} signature
 * @param {(key: string, previous: Node|null) => Node} render
 */
export function reconcile(container, keys, signature, render) {
  let registry = registries.get(container);
  if (!registry) {
    registry = new Map();
    registries.set(container, registry);
  }
  const previous = registry;
  /** @type {Map<string, {sig: string|number, node: Node}>} */
  const next = new Map();
  for (const key of keys) {
    const sig = signature(key);
    const existing = previous.get(key);
    if (existing && existing.sig === sig) {
      next.set(key, existing);
      continue;
    }
    const node = render(key, existing?.node ?? null);
    next.set(key, { sig, node });
  }
  for (const [key, entry] of previous) {
    if (next.get(key)?.node !== entry.node) {
      entry.node.parentNode?.removeChild(entry.node);
    }
  }
  let cursor = container.firstChild;
  for (const { node } of next.values()) {
    if (node === cursor) {
      cursor = cursor.nextSibling;
    } else {
      container.insertBefore(node, cursor);
    }
  }
  registries.set(container, next);
}

/** @param {Element} container */
export function resetReconcile(container) {
  registries.delete(container);
  container.textContent = '';
}

/**
 * @param {EventTarget|null} target
 * @returns {boolean} whether it takes typed text, so a shortcut or a focus move must leave it alone
 */
export function isEditable(target) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}
