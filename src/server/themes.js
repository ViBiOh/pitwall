import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CSS_CONTENT_TYPE, SVG_CONTENT_TYPE, toStaticFile } from './static.js';
import { WAKE_WORD_MAX_CHARS, WAKE_WORD_MIN_CHARS } from './constants.js';
import { isErrno } from './errors.js';
import { isRecord } from './record.js';
import { keyframesCss, cssBlock, THEME_NAME_RE } from './theme-css.js';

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
const ASSET_RE = /^[a-z0-9][a-z0-9-]*\.svg$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const WAKE_WORD_RE = new RegExp(`^[a-z]{${WAKE_WORD_MIN_CHARS},${WAKE_WORD_MAX_CHARS}}$`, 'i');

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
  if (!isRecord(parsed)) {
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
    if (isErrno(err, 'ENOENT')) {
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
    if (!folder.isDirectory() || !THEME_NAME_RE.test(themeId) || themeId === RESERVED_ID) {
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
