import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CSS_CONTENT_TYPE, SVG_CONTENT_TYPE, toStaticFile } from './static.js';

/** @typedef {import('../protocol.js').ThemeInfo} ThemeInfo */
/** @typedef {import('./static.js').StaticFile} StaticFile */

export const THEMES_CSS = '/themes.css';
const THEMES_DIR = 'themes';
const THEME_FILE = 'theme.json';
// The built in look of styles.css, which follows the system light or dark setting
const RESERVED_ID = 'default';
const FIELDS = new Set([
  'label',
  'productName',
  'greeting',
  'themeColor',
  'wakeWord',
  'wakeReplies',
  'style',
  'keyframes',
]);
const NAME_RE = /^[a-z][a-z0-9-]*$/;
const ASSET_RE = /^[a-z0-9][a-z0-9-]*\.svg$/;
const PROPERTY_RE = /^(--)?[a-z][a-z0-9-]*$/;
const AT_RULE_RE = /^@(media|supports|container)\s/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const WAKE_WORD_RE = /^[a-z]{2,30}$/i;
// Each of these could close the rule it sits in, or comment out the themes after it
const BREAKOUT_RE = /[{};\\]|\/\*/;

/**
 * @param {string} text
 * @returns {boolean} whether every quote, parenthesis and bracket is closed, in order
 */
function isBalanced(text) {
  /** @type {string[]} */
  const closers = [];
  let quote = null;
  for (const char of text) {
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(') {
      closers.push(')');
    } else if (char === '[') {
      closers.push(']');
    } else if (char === ')' || char === ']') {
      if (closers.pop() !== char) {
        return false;
      }
    }
  }
  return quote === null && closers.length === 0;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {string} where
 * @param {unknown} value
 * @returns {string} a list joined with commas, as in a background of several layers
 */
function cssValue(where, value) {
  const parts = Array.isArray(value) ? value : [value];
  if (
    parts.length === 0 ||
    parts.some(
      (part) =>
        typeof part !== 'string' ||
        part.trim() === '' ||
        BREAKOUT_RE.test(part) ||
        !isBalanced(part),
    )
  ) {
    throw new Error(
      `${where}: a value is a string or a list of strings, without { } ; \\ or /*, with balanced quotes, parentheses and brackets`,
    );
  }
  return parts.join(', ');
}

/**
 * @param {string} where
 * @param {unknown} style declarations, and nested rules for the objects among them
 * @param {string} indent
 * @returns {string[]}
 */
function cssBlock(where, style, indent) {
  if (!isObject(style)) {
    throw new Error(`${where}: not an object`);
  }
  return Object.entries(style).flatMap(([key, value]) => {
    const here = `${where} ${key}`;
    if (isObject(value)) {
      if (
        BREAKOUT_RE.test(key) ||
        !isBalanced(key) ||
        (key.startsWith('@') && !AT_RULE_RE.test(key))
      ) {
        throw new Error(`${here}: not a selector or a @media, @supports or @container rule`);
      }
      return [`${indent}${key} {`, ...cssBlock(here, value, `${indent}  `), `${indent}}`];
    }
    if (!PROPERTY_RE.test(key)) {
      throw new Error(`${here}: not a property name`);
    }
    return [`${indent}${key}: ${cssValue(here, value)};`];
  });
}

/**
 * @param {string} where
 * @param {unknown} keyframes
 * @param {Set<string>} taken names of the themes read before, as keyframes are global
 * @returns {string[]}
 */
function keyframesCss(where, keyframes, taken) {
  if (keyframes === undefined) {
    return [];
  }
  if (!isObject(keyframes)) {
    throw new Error(`${where} keyframes: not an object`);
  }
  return Object.entries(keyframes).flatMap(([name, stops]) => {
    if (!NAME_RE.test(name) || taken.has(name)) {
      throw new Error(`${where} keyframes ${name}: not a lowercase name unique to all themes`);
    }
    taken.add(name);
    return [`@keyframes ${name} {`, ...cssBlock(`${where} ${name}`, stops, '  '), '}'];
  });
}

/**
 * @param {string} where
 * @param {unknown} value
 * @param {RegExp|null} pattern
 * @returns {string|null}
 */
function optionalText(where, value, pattern) {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || value.trim() === '' || (pattern && !pattern.test(value))) {
    throw new Error(`${where}: not a usable string`);
  }
  return value;
}

/**
 * @param {string} where
 * @param {unknown} value
 * @param {string|null} wakeWord
 * @returns {string[]}
 */
function wakeReplies(where, value, wakeWord) {
  if (value === undefined) {
    return [];
  }
  if (
    wakeWord === null ||
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((reply) => typeof reply !== 'string' || reply.trim() === '')
  ) {
    throw new Error(`${where}: a non empty list of strings, next to a wakeWord`);
  }
  return value;
}

/**
 * @param {string} where
 * @param {string} themeId
 * @param {string} content
 * @param {Set<string>} taken
 * @returns {{theme: ThemeInfo, css: string[]}}
 */
function parseTheme(where, themeId, content, taken) {
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    throw new Error(`${where}: not JSON`, { cause: err });
  }
  if (!isObject(parsed)) {
    throw new Error(`${where}: not an object`);
  }
  const unknown = Object.keys(parsed).filter((key) => !FIELDS.has(key));
  if (unknown.length > 0) {
    throw new Error(`${where}: unknown fields ${unknown.join(', ')}`);
  }
  const label = optionalText(`${where} label`, parsed.label, null);
  if (label === null) {
    throw new Error(`${where}: label is missing`);
  }
  const wakeWord = optionalText(`${where} wakeWord`, parsed.wakeWord, WAKE_WORD_RE);
  return {
    theme: {
      id: themeId,
      label,
      productName: optionalText(`${where} productName`, parsed.productName, null),
      greeting: optionalText(`${where} greeting`, parsed.greeting, null),
      themeColor: optionalText(`${where} themeColor`, parsed.themeColor, COLOR_RE),
      wakeWord,
      wakeReplies: wakeReplies(`${where} wakeReplies`, parsed.wakeReplies, wakeWord),
    },
    css: [
      `:root[data-theme='${themeId}'] {`,
      ...cssBlock(`${where} style`, parsed.style ?? {}, '  '),
      '}',
      ...keyframesCss(where, parsed.keyframes, taken),
    ],
  };
}

/**
 * Every folder under themes is a theme: a theme.json and the SVG files its style uses, served
 * under /themes/<id>/. The styles of every theme make one stylesheet.
 * @param {string} webRoot
 * @returns {Promise<{themes: ThemeInfo[], files: Map<string, StaticFile>}>}
 */
export async function loadThemes(webRoot) {
  const dir = join(webRoot, THEMES_DIR);
  const folders = await readdir(dir, { withFileTypes: true }).catch((err) => {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
      return [];
    }
    throw err;
  });
  /** @type {ThemeInfo[]} */
  const themes = [];
  /** @type {Map<string, StaticFile>} */
  const files = new Map();
  /** @type {string[]} */
  const css = [];
  const taken = new Set();

  for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
    const themeId = folder.name;
    // Finder and editors leave files like .DS_Store behind, which must not stop the server
    if (themeId.startsWith('.')) {
      continue;
    }
    const where = `${THEMES_DIR}/${themeId}`;
    if (!folder.isDirectory() || !NAME_RE.test(themeId) || themeId === RESERVED_ID) {
      throw new Error(`${where}: a theme is a folder with a lowercase name other than default`);
    }
    for (const entry of await readdir(join(dir, themeId), { withFileTypes: true })) {
      if (entry.name === THEME_FILE || entry.name.startsWith('.')) {
        continue;
      }
      if (!entry.isFile() || !ASSET_RE.test(entry.name)) {
        throw new Error(`${where}/${entry.name}: a theme holds only ${THEME_FILE} and SVG files`);
      }
      const body = await readFile(join(dir, themeId, entry.name));
      files.set(`/${where}/${entry.name}`, toStaticFile(body, SVG_CONTENT_TYPE));
    }
    const content = await readFile(join(dir, themeId, THEME_FILE), 'utf8');
    const parsed = parseTheme(`${where}/${THEME_FILE}`, themeId, content, taken);
    themes.push(parsed.theme);
    css.push(...parsed.css);
  }

  files.set(THEMES_CSS, toStaticFile(Buffer.from(`${css.join('\n')}\n`), CSS_CONTENT_TYPE));
  return { themes: themes.sort((a, b) => a.label.localeCompare(b.label)), files };
}
