import { SUMMARY_MAX_CHARS } from '../constants.js';
import { oneLine, relPath, revealInvisible } from './format.js';

/** @typedef {{before: string, after: string, replaceAll: boolean}} DiffEdit */
/**
 * @typedef {{kind: 'command', command: string, description: string}
 *   | {kind: 'path', path: string}
 *   | {kind: 'diff', path: string, edits: DiffEdit[]}
 *   | {kind: 'pairs', pairs: [string, string][]}
 *   | {kind: 'markdown', text: string}
 *   | {kind: 'todos', items: {text: string, status: string}[]}
 *   | {kind: 'question', questions: string[]}
 *   | {kind: 'json', text: string}} ToolDetail
 */
/** @typedef {{text: string, danger: boolean}} ToolFlag */
/**
 * @typedef {object} ToolDescription
 * @property {string} label
 * @property {string} summary
 * @property {string} icon
 * @property {ToolDetail} detail
 * @property {ToolFlag[]} flags
 * @property {[string, string][]} extras top level input keys that neither the detail nor a flag shows
 */
/** @typedef {Omit<ToolDescription, 'flags'|'extras'> & {shown: string[]}} ToolBody */

const TODO_STATUSES = new Set(['pending', 'in_progress', 'completed']);

/**
 * @param {unknown} value
 * @returns {string}
 */
function str(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>[]}
 */
function records(value) {
  return Array.isArray(value)
    ? value.filter((item) => typeof item === 'object' && item !== null)
    : [];
}

/**
 * @param {Record<string, unknown>} input
 * @param {string[]} keys
 * @returns {[string, string][]}
 */
function pairsOf(input, keys) {
  /** @type {[string, string][]} */
  const pairs = [];
  for (const key of keys) {
    const value = input[key];
    if (value !== undefined && value !== null && value !== '') {
      pairs.push([key, revealInvisible(typeof value === 'string' ? value : JSON.stringify(value))]);
    }
  }
  return pairs;
}

/**
 * @param {string} url
 * @returns {string}
 */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * @param {unknown} input
 * @returns {string}
 */
function pretty(input) {
  try {
    return JSON.stringify(input, null, 2) ?? '';
  } catch {
    return '';
  }
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isSet(value) {
  return value !== undefined && value !== null && value !== false;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function valueText(value) {
  if (typeof value === 'string') {
    return value === '' ? '""' : revealInvisible(value);
  }
  return revealInvisible(JSON.stringify(value) ?? String(value));
}

/** @type {(value: unknown) => ToolFlag|null} */
const backgroundFlag = (value) =>
  isSet(value) ? { text: 'Runs in the background', danger: false } : null;

/** @type {Record<string, (value: unknown) => ToolFlag|null>} */
const AGENT_FLAGS = {
  run_in_background: backgroundFlag,
  isolation: (value) =>
    isSet(value) ? { text: `Isolation: ${valueText(value)}`, danger: value === 'remote' } : null,
};

/** @type {Record<string, Record<string, (value: unknown) => ToolFlag|null>>} */
const FLAG_RULES = {
  Bash: {
    dangerouslyDisableSandbox: (value) =>
      isSet(value) ? { text: 'Runs outside the sandbox', danger: true } : null,
    run_in_background: backgroundFlag,
  },
  Edit: {
    replace_all: (value) => (isSet(value) ? { text: 'Replaces every match', danger: false } : null),
  },
  NotebookEdit: {
    edit_mode: (value) =>
      value === undefined
        ? null
        : { text: `Edit mode: ${valueText(value)}`, danger: value !== 'replace' },
  },
  Agent: AGENT_FLAGS,
  Task: AGENT_FLAGS,
};

/**
 * @param {string} name
 * @param {Record<string, unknown>} input
 * @returns {{flags: ToolFlag[], keys: string[]}} keys are the inputs the flags stand for
 */
function flagsOf(name, input) {
  const rules = Object.entries(FLAG_RULES[name] ?? {});
  const flags = rules.map(([key, rule]) => rule(input[key])).filter((flag) => flag !== null);
  if (name === 'MultiEdit' && records(input.edits).some((edit) => isSet(edit.replace_all))) {
    flags.push({ text: 'Replaces every match', danger: false });
  }
  return { flags, keys: rules.map(([key]) => key) };
}

/**
 * @param {string} name
 * @param {Record<string, unknown>} input
 * @param {string} cwd
 * @returns {ToolDescription}
 */
export function describeTool(name, input, cwd) {
  const { shown, ...body } = describeBody(name, input, cwd);
  const { flags, keys } = flagsOf(name, input);
  const covered = new Set([...shown, ...keys]);
  const extras = Object.entries(input)
    .filter(([key, value]) => !covered.has(key) && value !== undefined)
    .map(
      ([key, value]) => /** @type {[string, string]} */ ([revealInvisible(key), valueText(value)]),
    );
  return { ...body, flags, extras };
}

/**
 * @param {string} name
 * @param {Record<string, unknown>} input
 * @param {string} cwd
 * @returns {ToolBody}
 */
function describeBody(name, input, cwd) {
  const filePath = relPath(str(input.file_path), cwd);

  switch (name) {
    case 'Bash': {
      const command = revealInvisible(str(input.command));
      const description = revealInvisible(str(input.description));
      return {
        label: 'Bash',
        summary: oneLine(description || command.split('\n')[0], SUMMARY_MAX_CHARS),
        icon: 'terminal',
        detail: { kind: 'command', command, description },
        shown: ['command', 'description'],
      };
    }
    case 'Read': {
      const offset = input.offset;
      const limit = input.limit;
      let range = '';
      if (typeof offset === 'number' || typeof limit === 'number') {
        range = `:${typeof offset === 'number' ? offset : 0}${typeof limit === 'number' ? `+${limit}` : ''}`;
      }
      return {
        label: 'Read',
        summary: `${filePath}${range}`,
        icon: 'file',
        detail: { kind: 'path', path: filePath },
        shown: ['file_path'],
      };
    }
    case 'Edit':
      return {
        label: 'Edit',
        summary: filePath,
        icon: 'edit',
        detail: {
          kind: 'diff',
          path: filePath,
          edits: [
            {
              before: str(input.old_string),
              after: str(input.new_string),
              replaceAll: input.replace_all === true,
            },
          ],
        },
        shown: ['file_path', 'old_string', 'new_string'],
      };
    case 'Write':
      return {
        label: 'Write',
        summary: filePath,
        icon: 'edit',
        detail: {
          kind: 'diff',
          path: filePath,
          edits: [{ before: '', after: str(input.content), replaceAll: false }],
        },
        shown: ['file_path', 'content'],
      };
    case 'NotebookEdit': {
      const notebook = relPath(str(input.notebook_path), cwd);
      return {
        label: 'NotebookEdit',
        summary: notebook,
        icon: 'edit',
        detail: {
          kind: 'diff',
          path: notebook,
          edits: [{ before: '', after: str(input.new_source), replaceAll: false }],
        },
        shown: ['notebook_path', 'new_source'],
      };
    }
    case 'MultiEdit':
      return {
        label: 'MultiEdit',
        summary: filePath,
        icon: 'edit',
        detail: {
          kind: 'diff',
          path: filePath,
          edits: records(input.edits).map((edit) => ({
            before: str(edit.old_string),
            after: str(edit.new_string),
            replaceAll: edit.replace_all === true,
          })),
        },
        shown: ['file_path', 'edits'],
      };
    case 'Glob':
    case 'Grep': {
      const where = str(input.path);
      const keys = ['pattern', 'path', 'glob', 'type', 'output_mode'];
      return {
        label: name,
        summary: `${str(input.pattern)}${where ? ` in ${relPath(where, cwd)}` : ''}`,
        icon: 'search',
        detail: { kind: 'pairs', pairs: pairsOf(input, keys) },
        shown: keys,
      };
    }
    case 'WebFetch':
      return {
        label: 'WebFetch',
        summary: hostOf(str(input.url)),
        icon: 'globe',
        detail: { kind: 'pairs', pairs: pairsOf(input, ['url', 'prompt']) },
        shown: ['url', 'prompt'],
      };
    case 'WebSearch':
      return {
        label: 'WebSearch',
        summary: str(input.query),
        icon: 'globe',
        detail: { kind: 'pairs', pairs: pairsOf(input, ['query']) },
        shown: ['query'],
      };
    case 'Agent':
    case 'Task':
      return {
        label: 'Agent',
        summary: [str(input.description), str(input.subagent_type)].filter(Boolean).join(' · '),
        icon: 'agent',
        detail: { kind: 'markdown', text: str(input.prompt) },
        shown: ['prompt'],
      };
    case 'TodoWrite': {
      const todos = records(input.todos);
      return {
        label: 'Todos',
        summary: `${todos.length} todos`,
        icon: 'list',
        detail: {
          kind: 'todos',
          items: todos.map((todo) => ({
            text: revealInvisible(str(todo.content) || str(todo.activeForm)),
            status: TODO_STATUSES.has(str(todo.status)) ? str(todo.status) : 'pending',
          })),
        },
        shown: ['todos'],
      };
    }
    case 'AskUserQuestion': {
      const questions = records(input.questions).map((item) => revealInvisible(str(item.question)));
      return {
        label: 'Question',
        summary: questions[0] ?? '',
        icon: 'question',
        detail: { kind: 'question', questions },
        shown: ['questions'],
      };
    }
    case 'ExitPlanMode':
      return {
        label: 'Plan',
        summary: 'Plan',
        icon: 'plan',
        detail: { kind: 'markdown', text: str(input.plan) },
        shown: ['plan'],
      };
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      return {
        label: mcp ? 'MCP' : name,
        summary: mcp ? `${mcp[1]} · ${mcp[2]}` : name,
        icon: mcp ? 'plug' : 'tool',
        detail: { kind: 'json', text: pretty(input) },
        shown: Object.keys(input),
      };
    }
  }
}
