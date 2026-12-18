import { HIGHLIGHT_MAX_CHARS, HIGHLIGHT_MAX_LINE } from '../constants.js';
import Prism from '../vendor/prism.js';
import { revealInvisible } from './format.js';

/** @typedef {{type: string, alias?: string|string[], content: string|PrismToken|(string|PrismToken)[]}} PrismToken */
/** @typedef {{languages: Record<string, unknown>, tokenize(text: string, grammar: object): (string|PrismToken)[]}} PrismApi */
/** @typedef {'comment'|'keyword'|'string'|'number'|'function'|'variable'|'punctuation'|'inserted'|'deleted'} SyntaxKind */
/** @typedef {{text: string, kind: SyntaxKind|null}} Segment */
/** @typedef {import('./markdown-dom.js').DocLike} DocLike */
/** @typedef {import('./markdown-dom.js').NodeLike} NodeLike */

const prism = /** @type {PrismApi} */ (/** @type {unknown} */ (Prism));

// Fence names Claude writes that Prism knows under another name
const FENCE_ALIASES = new Map([
  ['zsh', 'bash'],
  ['console', 'bash'],
  ['shellscript', 'bash'],
  ['golang', 'go'],
  ['python3', 'python'],
  ['jsonc', 'json'],
]);

// The file types an edit or a read most often shows, by the fence name of their language
/** @type {Record<string, string[]>} */
const EXTENSIONS_OF_LANGUAGE = {
  javascript: ['js', 'mjs', 'cjs', 'jsx'],
  typescript: ['ts', 'mts', 'cts', 'tsx'],
  python: ['py', 'pyi'],
  bash: ['sh', 'bash', 'zsh', 'bashrc', 'zshrc', 'profile'],
  json: ['json', 'jsonc'],
  yaml: ['yml', 'yaml'],
  diff: ['diff', 'patch'],
  go: ['go'],
  sql: ['sql'],
  markdown: ['md', 'markdown'],
};

const EXTENSION_LANGUAGES = new Map(
  Object.entries(EXTENSIONS_OF_LANGUAGE).flatMap(([lang, extensions]) =>
    extensions.map((ext) => [ext, lang]),
  ),
);

/** @type {Record<SyntaxKind, string[]>} */
const TYPES_OF_KIND = {
  comment: ['comment', 'prolog', 'shebang', 'doctype', 'cdata'],
  keyword: ['keyword', 'atrule', 'important', 'directive', 'coord', 'tag'],
  string: ['string', 'char', 'regex', 'attr-value', 'url', 'template-string'],
  number: ['number', 'boolean', 'constant', 'symbol', 'null', 'datetime'],
  function: ['function', 'class-name', 'builtin', 'decorator', 'annotation'],
  variable: ['variable', 'parameter', 'property', 'assign-left', 'environment'],
  punctuation: ['punctuation', 'operator'],
  inserted: ['inserted'],
  deleted: ['deleted'],
};

const KINDS = new Map(
  Object.entries(TYPES_OF_KIND).flatMap(([kind, types]) =>
    types.map((type) => [type, /** @type {SyntaxKind} */ (kind)]),
  ),
);

/**
 * @param {string} lang the info string of a code fence
 * @returns {object|null} the grammar, null for a language that is not bundled
 */
function grammarOf(lang) {
  const name = lang.toLowerCase();
  const known = FENCE_ALIASES.get(name) ?? name;
  // languages also holds Prism's helpers (extend, insertBefore) next to the grammars
  const grammar = Object.hasOwn(prism.languages, known) ? prism.languages[known] : null;
  return grammar !== null && typeof grammar === 'object' ? grammar : null;
}

/**
 * @param {PrismToken} token
 * @param {SyntaxKind|null} inherited
 * @returns {SyntaxKind|null}
 */
function kindOf(token, inherited) {
  const aliases = token.alias === undefined ? [] : [token.alias].flat();
  for (const type of [token.type, ...aliases]) {
    const kind = KINDS.get(type);
    if (kind !== undefined) {
      return kind;
    }
  }
  return inherited;
}

/**
 * @param {string|PrismToken|(string|PrismToken)[]} content
 * @param {SyntaxKind|null} kind
 * @param {Segment[]} into
 */
function flatten(content, kind, into) {
  if (typeof content === 'string') {
    const last = into.at(-1);
    if (last !== undefined && last.kind === kind) {
      last.text += content;
    } else if (content !== '') {
      into.push({ text: content, kind });
    }
    return;
  }
  if (Array.isArray(content)) {
    for (const part of content) {
      flatten(part, kind, into);
    }
    return;
  }
  flatten(content.content, kindOf(content, kind), into);
}

/**
 * @param {string} text
 * @returns {boolean} whether no line is longer than the highlighter handles
 */
function linesFit(text) {
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) {
      end = text.length;
    }
    if (end - start > HIGHLIGHT_MAX_LINE) {
      return false;
    }
    start = end + 1;
  }
  return true;
}

/**
 * @param {string} text
 * @param {string} lang the info string of a code fence
 * @returns {Segment[]|null} the text cut into runs of one kind, null when it stays plain
 */
export function highlight(text, lang) {
  const grammar = lang === '' || text.length > HIGHLIGHT_MAX_CHARS ? null : grammarOf(lang);
  if (grammar === null || !linesFit(text)) {
    return null;
  }
  /** @type {Segment[]} */
  const segments = [];
  flatten(prism.tokenize(text, grammar), null, segments);
  return segments;
}

/**
 * @param {string} path
 * @returns {string} the fence name for the file, '' when none is bundled
 */
export function languageOfPath(path) {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : (EXTENSION_LANGUAGES.get(name.slice(dot + 1)) ?? '');
}

/**
 * @param {DocLike} doc
 * @param {string} text
 * @param {string} lang a fence name, '' for plain text
 * @returns {NodeLike[]} the text with its invisible characters shown, in coloured runs when the language is known
 */
export function highlightNodes(doc, text, lang) {
  const segments = highlight(text, lang);
  if (segments === null) {
    return [doc.createTextNode(revealInvisible(text))];
  }
  return segments.map(({ text: run, kind }) => {
    const node = doc.createTextNode(revealInvisible(run));
    if (kind === null) {
      return node;
    }
    const span = doc.createElement('span');
    span.setAttribute('class', `syn-${kind}`);
    span.appendChild(node);
    return span;
  });
}
