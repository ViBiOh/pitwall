import { MAX_SKILLS, SKILL_TEXT_MAX_CHARS } from './constants.js';
import { cleanText } from './text.js';

/** @typedef {import('../protocol.js').Skill} Skill */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').SlashCommand} SlashCommand */

const MCP_SUFFIX = ' (MCP)';

/**
 * Claude Code's own commands are left out, and so are MCP prompts: the MCP panel owns those.
 * @param {SlashCommand[]} commands
 * @returns {Skill[]}
 */
export function toSkills(commands) {
  /** @type {Map<string, Skill>} */
  const skills = new Map();
  for (const command of commands) {
    const name = cleanText(command.name, SKILL_TEXT_MAX_CHARS);
    if (command.builtin || name === '' || name.endsWith(MCP_SUFFIX) || skills.has(name)) {
      continue;
    }
    skills.set(name, {
      name,
      description: cleanText(command.description, SKILL_TEXT_MAX_CHARS),
      argumentHint: cleanText(command.argumentHint, SKILL_TEXT_MAX_CHARS),
    });
  }
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SKILLS);
}
