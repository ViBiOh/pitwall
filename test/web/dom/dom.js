/// <reference types="node" />

import { settle } from '../../helpers/wait.js';

const SELECTOR =
  /^([a-z0-9-]*)(?:#([\w-]+))?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:=["']([^"']*)["'])?\])?$/;

/**
 * @typedef {object} FakeEvent
 * @property {string} type
 * @property {unknown} [target]
 * @property {boolean} [defaultPrevented]
 * @property {() => void} [preventDefault]
 * @property {() => void} [stopPropagation]
 * @property {unknown} [key]
 * @property {any} [clipboardData]
 * @property {any} [dataTransfer]
 * @property {any} [shiftKey]
 */

/**
 * @param {string} type
 * @param {Record<string, unknown>} [props]
 * @returns {any}
 */
export function fakeEvent(type, props = {}) {
  return { type, ...props };
}

class FakeNode {
  /** @type {FakeNode|null} */
  parentNode = null;
  /** @type {FakeNode[]} */
  childNodes = [];
  /** @type {Map<string, ((event: any) => void)[]>} */
  listeners = new Map();
  // A node counts as attached until something takes it out of its parent, which is all these tests need to tell.
  detached = false;

  get isConnected() {
    return !this.detached;
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  /** @returns {FakeNode|null} */
  get lastChild() {
    return this.childNodes.at(-1) ?? null;
  }

  get nextSibling() {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  /** @param {any} child */
  appendChild(child) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    child.detached = false;
    this.childNodes.push(child);
    return child;
  }

  /**
   * @param {any} child
   * @param {any} reference
   */
  insertBefore(child, reference) {
    if (reference === null) {
      return this.appendChild(child);
    }
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    child.detached = false;
    this.childNodes.splice(this.childNodes.indexOf(reference), 0, child);
    return child;
  }

  /** @param {any} child */
  removeChild(child) {
    const position = this.childNodes.indexOf(child);
    if (position >= 0) {
      this.childNodes.splice(position, 1);
      child.detached = true;
    }
    child.parentNode = null;
    return child;
  }

  remove() {
    this.parentNode?.removeChild(this);
  }

  /** @param {...any} children */
  append(...children) {
    for (const child of children) {
      this.appendChild(typeof child === 'string' ? new FakeText(child) : child);
    }
  }

  /** @param {...any} children */
  replaceChildren(...children) {
    for (const child of [...this.childNodes]) {
      this.removeChild(child);
    }
    this.append(...children);
  }

  /** @param {any} other */
  replaceWith(other) {
    const parent = this.parentNode;
    parent?.insertBefore(other, this);
    parent?.removeChild(this);
  }

  /** @param {any} node */
  contains(node) {
    for (let current = node; current; current = current.parentNode) {
      if (current === this) {
        return true;
      }
    }
    return false;
  }

  /**
   * @param {string} type
   * @param {(event: any) => void} listener
   */
  addEventListener(type, listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  /**
   * @param {string} type
   * @param {(event: any) => void} listener
   */
  removeEventListener(type, listener) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener),
    );
  }

  /**
   * Events bubble to the root of the tree this node is in, and on to the document when it is attached.
   * @param {FakeEvent} event
   * @returns {boolean} false when a listener called preventDefault
   */
  dispatchEvent(event) {
    event.target ??= this;
    event.defaultPrevented ??= false;
    event.preventDefault ??= () => {
      event.defaultPrevented = true;
    };
    event.stopPropagation ??= () => {};
    /** @type {FakeNode|null} */
    let current = this;
    while (current) {
      for (const listener of current.listeners.get(event.type) ?? []) {
        listener(event);
      }
      current = current.parentNode;
    }
    return !event.defaultPrevented;
  }

  /** @returns {string} */
  get textContent() {
    return this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    this.replaceChildren(...(value === '' ? [] : [new FakeText(String(value))]));
  }
}

class FakeText extends FakeNode {
  /** @param {string} data */
  constructor(data) {
    super();
    this.data = data;
  }

  /** @override */
  get textContent() {
    return this.data;
  }

  /** @override */
  set textContent(value) {
    this.data = value;
  }
}

/**
 * @param {FakeElement} element
 * @param {string} selector
 * @returns {boolean}
 */
function matches(element, selector) {
  const parts = SELECTOR.exec(selector.trim());
  if (!parts) {
    throw new Error(`unsupported selector ${selector}`);
  }
  const [, tag, identifier, classes, attribute, expected] = parts;
  if (tag && element.tagName.toLowerCase() !== tag) {
    return false;
  }
  if (identifier !== undefined && element.getAttribute('id') !== identifier) {
    return false;
  }
  for (const name of classes.split('.').filter(Boolean)) {
    if (!element.classList.contains(name)) {
      return false;
    }
  }
  if (attribute === undefined) {
    return true;
  }
  return (
    element.hasAttribute(attribute) &&
    (expected === undefined || element.getAttribute(attribute) === expected)
  );
}

const BOOLEAN_ATTRIBUTES = ['hidden', 'disabled', 'open', 'checked'];

class FakeElement extends FakeNode {
  /** @param {string} tag */
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    /** @type {Map<string, string>} */
    this.attributes = new Map();
    this.valueText = '';
    /** @type {any} */
    this.files = null;
    /** @type {Map<string, string>} */
    this.cssProperties = new Map();
    this.style = {
      setProperty: (/** @type {string} */ name, /** @type {string} */ value) =>
        this.cssProperties.set(name, value),
    };
    this.classList = {
      add: (/** @type {string[]} */ ...names) => {
        this.className = [...new Set([...this.classNames(), ...names])].join(' ');
      },
      remove: (/** @type {string[]} */ ...names) => {
        this.className = this.classNames()
          .filter((candidate) => !names.includes(candidate))
          .join(' ');
      },
      contains: (/** @type {string} */ name) => this.classNames().includes(name),
    };
    this.dataset = new Proxy(/** @type {Record<string, string|undefined>} */ ({}), {
      get: (_target, name) => this.getAttribute(`data-${String(name)}`) ?? undefined,
      set: (_target, name, value) => {
        this.setAttribute(`data-${String(name)}`, value);
        return true;
      },
    });
    this.isContentEditable = false;
    this.scrollTop = 0;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    /** @type {number|null} */
    this.capturedPointer = null;
  }

  classNames() {
    return (this.getAttribute('class') ?? '').split(' ').filter(Boolean);
  }

  get className() {
    return this.getAttribute('class') ?? '';
  }

  set className(value) {
    this.setAttribute('class', value);
  }

  /**
   * @param {string} name
   * @param {unknown} value
   */
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  /** @param {string} name */
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  /** @param {string} name */
  hasAttribute(name) {
    return this.attributes.has(name);
  }

  /** @param {string} name */
  removeAttribute(name) {
    this.attributes.delete(name);
  }

  /**
   * @param {string} name
   * @param {boolean} [force]
   */
  toggleAttribute(name, force) {
    const enabled = force ?? !this.hasAttribute(name);
    if (enabled) {
      this.setAttribute(name, '');
    } else {
      this.removeAttribute(name);
    }
    return enabled;
  }

  get value() {
    if (this.tagName === 'SELECT' && this.valueText === '') {
      return this.querySelectorAll('option')[0]?.valueText ?? '';
    }
    return this.valueText;
  }

  // A browser puts the caret at the end of a value set by script
  set value(value) {
    this.valueText = String(value);
    this.selectionStart = this.valueText.length;
    this.selectionEnd = this.valueText.length;
  }

  /**
   * @param {number} start
   * @param {number} end
   */
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  get title() {
    return this.getAttribute('title') ?? '';
  }

  set title(value) {
    this.setAttribute('title', value);
  }

  get placeholder() {
    return this.getAttribute('placeholder') ?? '';
  }

  set placeholder(value) {
    this.setAttribute('placeholder', value);
  }

  get scrollHeight() {
    return 100;
  }

  get clientHeight() {
    return 100;
  }

  /** @param {string} selector */
  querySelectorAll(selector) {
    const wanted = selector.split(',');
    /** @type {FakeElement[]} */
    const found = [];
    const walk = (/** @type {FakeNode} */ node) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (wanted.some((candidate) => matches(child, candidate))) {
            found.push(child);
          }
          walk(child);
        }
      }
    };
    walk(this);
    return found;
  }

  /** @param {string} selector */
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  focus() {
    // Browsers ignore focus() inside an inert subtree, which is how a focus call lost behind an overlay shows up.
    for (let node = /** @type {any} */ (this); node; node = node.parentNode) {
      if (node.inert === true) {
        return;
      }
    }
    const document = /** @type {any} */ (globalThis.document);
    document.activeElement = this;
    this.dispatchEvent(fakeEvent('focusin'));
  }

  select() {}

  /** @param {number} pointerId */
  setPointerCapture(pointerId) {
    this.capturedPointer = pointerId;
  }

  click() {
    if (this.hasAttribute('disabled')) {
      return;
    }
    const proceed = this.dispatchEvent(fakeEvent('click'));
    if (
      proceed &&
      this.tagName === 'BUTTON' &&
      (this.getAttribute('type') ?? 'submit') === 'submit'
    ) {
      /** @type {FakeNode|null} */
      let form = this.parentNode;
      while (form && !(form instanceof FakeElement && form.tagName === 'FORM')) {
        form = form.parentNode;
      }
      form?.dispatchEvent(fakeEvent('submit'));
    }
  }

  getBoundingClientRect() {
    return { top: 0, bottom: 100, height: 100 };
  }
}

for (const name of BOOLEAN_ATTRIBUTES) {
  Object.defineProperty(FakeElement.prototype, name, {
    get() {
      return this.hasAttribute(name);
    },
    set(value) {
      this.toggleAttribute(name, Boolean(value));
    },
  });
}

class FakeDocument extends FakeNode {
  body = new FakeElement('body');
  hidden = false;
  windowFocused = true;
  /** @type {FakeElement} */
  activeElement = this.body;

  hasFocus() {
    return this.windowFocused;
  }

  /** @param {string} tag */
  createElement(tag) {
    return new FakeElement(tag);
  }

  /**
   * @param {string} _namespace
   * @param {string} tag
   */
  createElementNS(_namespace, tag) {
    return new FakeElement(tag);
  }

  /** @param {string} text */
  createTextNode(text) {
    return new FakeText(text);
  }

  querySelector() {
    return null;
  }
}

class FakeFileReader {
  /** @type {Record<string, () => void>} */
  handlers = {};
  result = '';
  error = null;

  /**
   * @param {string} type
   * @param {() => void} handler
   */
  addEventListener(type, handler) {
    this.handlers[type] = handler;
  }

  /** @param {Blob} blob */
  readAsDataURL(blob) {
    blob.arrayBuffer().then((buffer) => {
      this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`;
      this.handlers.load?.();
    });
  }
}

/** @type {(() => void)[]} */
const frames = [];
let framesRun = 0;

function runFrames() {
  for (const frame of frames.splice(0)) {
    framesRun += 1;
    frame();
  }
}

/**
 * @returns {{document: FakeDocument, windowOpens: string[]}}
 */
export function installDom() {
  const document = new FakeDocument();
  /** @type {string[]} */
  const windowOpens = [];
  Object.assign(globalThis, {
    document,
    Node: FakeNode,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    FileReader: FakeFileReader,
    requestAnimationFrame: (/** @type {() => void} */ callback) => {
      frames.push(callback);
      setImmediate(runFrames);
    },
    window: {
      innerHeight: 800,
      open: (/** @type {string} */ href) => windowOpens.push(href),
      addEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: { platform: 'Linux', clipboard: { writeText: async () => {} } },
    configurable: true,
  });
  return { document, windowOpens };
}

/**
 * Object URLs are tracked instead of created, so a test can see which ones are still live.
 * @returns {{live: Set<string>, created: string[], revoked: string[]}}
 */
export function trackObjectUrls() {
  /** @type {Set<string>} */
  const live = new Set();
  /** @type {string[]} */
  const created = [];
  /** @type {string[]} */
  const revoked = [];
  URL.createObjectURL = () => {
    const url = `blob:test/${created.length + 1}`;
    created.push(url);
    live.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    revoked.push(url);
    live.delete(url);
  };
  return { live, created, revoked };
}

/**
 * Elements are typed loosely: tests treat them as the real DOM elements the UI believes it built.
 * @param {any} root
 * @param {string} selector
 * @returns {any[]}
 */
export function all(root, selector) {
  return root.querySelectorAll(selector);
}

/**
 * @param {any} root
 * @param {string} selector
 * @returns {any}
 */
export function one(root, selector) {
  const found = root.querySelector(selector);
  if (found === null) {
    throw new Error(`no element matches ${selector}`);
  }
  return found;
}

/**
 * @param {any} node
 * @returns {string|null} the name of the `tone-<name>` class the element carries
 */
export function toneOf(node) {
  const found = node.classNames().find((/** @type {string} */ name) => name.startsWith('tone-'));
  return found === undefined ? null : found.slice('tone-'.length);
}

/**
 * Lets promises and animation frames run until a pass finds nothing left to do: promises settle before the next macrotask.
 * @returns {Promise<void>}
 */
export async function pause() {
  let before;
  do {
    before = framesRun;
    await settle();
  } while (framesRun !== before || frames.length > 0);
}

/** @returns {any} the element that has focus */
export function focused() {
  return globalThis.document.activeElement;
}
