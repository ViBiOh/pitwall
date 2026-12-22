import { isAbsolute, relative } from 'node:path';
import { isInside } from './project-root.js';

const FILE_TOOLS = ['Read', 'Edit', 'Write', 'NotebookEdit'];
const WRITE_TOOLS = ['Edit', 'Write', 'NotebookEdit'];

// Either one mints a login link, which hands over the token by another road. `make` is left out
// on purpose: a rule on it would break every project that has a Makefile. Text globs also miss a
// command that changes directory first (`cd bin && node pitwall.js url`): a known gap.
const COMMAND_RULES = ['Bash(*pitwall.sh*)', 'Bash(*bin/pitwall.js*)'];

/** @param {string} path */
const absoluteRule = (path) => `/${path}`;

/**
 * Bash rules match the command text as typed, so a path under the home directory needs a rule
 * for each way a shell lets one spell it.
 * @param {string} path
 * @param {string} home
 * @returns {string[]}
 */
function shellSpellings(path, home) {
  const rest = relative(home, path);
  if (rest === '' || !isAbsolute(home) || !isInside(home, path)) {
    return [path];
  }
  return [path, `~/${rest}`, `$HOME/${rest}`, `\${HOME}/${rest}`];
}

/**
 * @param {string} path
 * @param {string} home
 * @returns {string[]}
 */
const bashRules = (path, home) =>
  shellSpellings(path, home).map((spelling) => `Bash(*${spelling}*)`);

/**
 * Deny rules that keep the agent away from the token and the socket, from the commands that mint
 * a login link, and from rewriting the favorites file that the next start trusts. This is defense in depth (a shell can still build a
 * path some other way), not a sandbox.
 * @param {{stateRoot: string, configDir: string, socketPath: string | null, home: string}} paths
 * @returns {string[]}
 */
export function buildDenyRules({ stateRoot, configDir, socketPath, home }) {
  const rules = [
    ...FILE_TOOLS.map((tool) => `${tool}(${absoluteRule(stateRoot)}/**)`),
    ...WRITE_TOOLS.map((tool) => `${tool}(${absoluteRule(configDir)}/**)`),
    ...bashRules(stateRoot, home),
    ...bashRules(configDir, home),
    ...COMMAND_RULES,
  ];
  if (socketPath && !isInside(stateRoot, socketPath)) {
    rules.push(...FILE_TOOLS.map((tool) => `${tool}(${absoluteRule(socketPath)})`));
    rules.push(...bashRules(socketPath, home));
  }
  return rules;
}

/**
 * Paths the sandbox of Claude Code keeps unreadable when the user has it on. They are added to
 * whatever the user's settings deny, and the sandbox itself is never switched on here.
 * @param {{stateRoot: string, socketPath: string | null}} paths
 * @returns {string[]}
 */
export function buildSandboxDenyRead({ stateRoot, socketPath }) {
  return socketPath && !isInside(stateRoot, socketPath) ? [stateRoot, socketPath] : [stateRoot];
}
