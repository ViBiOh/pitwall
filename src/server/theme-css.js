import { isRecord } from './record.js';

export const THEME_NAME_RE = /^[a-z][a-z0-9-]*$/;
const PROPERTY_RE = /^(--)?[a-z][a-z0-9-]*$/;
const AT_RULE_RE = /^@(media|supports|container)\s/;
// Each of these could close the rule it sits in, or comment out the themes after it
const BREAKOUT_RE = /[{};\\]|\/\*/;

/**
 * @param {string} text
 * @returns {boolean} whether every quote, parenthesis and bracket is closed, in order
 */
export function isBalanced(text) {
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
 * @param {string} where
 * @param {unknown} value
 * @returns {string} a list joined with commas, as in a background of several layers
 */
export function cssValue(where, value) {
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
export function cssBlock(where, style, indent) {
  if (!isRecord(style)) {
    throw new Error(`${where}: not an object`);
  }
  return Object.entries(style).flatMap(([key, value]) => {
    const here = `${where} ${key}`;
    if (isRecord(value)) {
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
export function keyframesCss(where, keyframes, taken) {
  if (keyframes === undefined) {
    return [];
  }
  if (!isRecord(keyframes)) {
    throw new Error(`${where} keyframes: not an object`);
  }
  return Object.entries(keyframes).flatMap(([name, stops]) => {
    if (!THEME_NAME_RE.test(name) || taken.has(name)) {
      throw new Error(`${where} keyframes ${name}: not a lowercase name unique to all themes`);
    }
    taken.add(name);
    return [`@keyframes ${name} {`, ...cssBlock(`${where} ${name}`, stops, '  '), '}'];
  });
}
