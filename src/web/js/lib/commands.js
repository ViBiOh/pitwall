import { COMMAND_MENU_MAX } from '../constants.js';

/** @typedef {import('../../../protocol.js').Skill} Skill */
/**
 * @typedef {object} CommandMatch
 * @property {Skill} skill
 * @property {'name'|'description'|null} field where the query was found, null for an empty query
 * @property {number} start of the found text in that field
 * @property {number} end
 */

const SPACE_RE = /\s/;

/**
 * What follows the slash of a message that starts with one, while the caret is still in that first word.
 * @param {string} text
 * @param {number} caret
 * @returns {string|null} null when no command is being typed
 */
export function commandQuery(text, caret) {
  if (!text.startsWith('/') || caret < 1) {
    return null;
  }
  const typed = text.slice(1, caret);
  return SPACE_RE.test(typed) ? null : typed;
}

/**
 * Names that start with the query come first, then names that hold it, then descriptions that do.
 * @param {Skill[]} skills sorted by name
 * @param {string} query
 * @returns {CommandMatch[]}
 */
export function matchCommands(skills, query) {
  const needle = query.toLowerCase();
  /** @type {CommandMatch[][]} */
  const ranks = [[], [], []];
  for (const skill of skills) {
    if (needle === '') {
      ranks[0].push({ skill, field: null, start: 0, end: 0 });
      continue;
    }
    const inName = skill.name.toLowerCase().indexOf(needle);
    if (inName !== -1) {
      ranks[inName === 0 ? 0 : 1].push({
        skill,
        field: 'name',
        start: inName,
        end: inName + needle.length,
      });
      continue;
    }
    const inDescription = skill.description.toLowerCase().indexOf(needle);
    if (inDescription !== -1) {
      ranks[2].push({
        skill,
        field: 'description',
        start: inDescription,
        end: inDescription + needle.length,
      });
    }
  }
  return ranks.flat().slice(0, COMMAND_MENU_MAX);
}

/**
 * Replaces the first word with the command and leaves the caret after the space that follows it.
 * @param {string} text
 * @param {string} name
 * @returns {{text: string, caret: number}}
 */
export function completeCommand(text, name) {
  const head = `/${name}`;
  const end = text.search(SPACE_RE);
  const rest = end === -1 ? ' ' : text.slice(end);
  return { text: `${head}${rest}`, caret: head.length + 1 };
}

/**
 * A message that starts with `!` is a shell command, run on the host instead of sent to the agent.
 * @param {string} text the message as typed
 * @returns {string|null} the command without the `!`, trimmed; null for a message to the agent
 */
export function shellCommandOf(text) {
  return text.startsWith('!') ? text.slice(1).trim() : null;
}

/**
 * @typedef {{type: 'move', step: 1|-1}|{type: 'dismiss'}|{type: 'pick', name: string}} MenuIntent
 */
/**
 * @typedef {object} MenuKey
 * @property {string} key
 * @property {boolean} shiftKey
 * @property {boolean} isComposing
 * @property {boolean} ctrlKey
 * @property {boolean} metaKey
 * @property {boolean} altKey
 */

/**
 * What a key does to the open command list. Every intent consumes the key.
 * @param {MenuKey} input
 * @param {string|null} current the highlighted command, null when there is none to pick
 * @returns {MenuIntent|null} null when the key is not for the list
 */
export function steerMenu(input, current) {
  if (input.isComposing || input.ctrlKey || input.metaKey || input.altKey) {
    return null;
  }
  if (input.key === 'ArrowDown' || input.key === 'ArrowUp') {
    return { type: 'move', step: input.key === 'ArrowDown' ? 1 : -1 };
  }
  if (input.key === 'Escape') {
    return { type: 'dismiss' };
  }
  if (current !== null && (input.key === 'Enter' || input.key === 'Tab') && !input.shiftKey) {
    return { type: 'pick', name: current };
  }
  return null;
}
