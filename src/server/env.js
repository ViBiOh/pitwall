const CLIENT_APP_ENV = 'CLAUDE_AGENT_SDK_CLIENT_APP';
const STATE_EVENTS_ENV = 'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS';

export const STRIPPED_ENV = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_TASK_LIST_ID',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  // tmux treats a pane that has them as nested and writes into the caller's session
  'TMUX',
  'TMUX_PANE',
];

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} version
 * @param {string[]} [deny] more variables to leave out, from --env-deny
 * @returns {{env: Record<string, string | undefined>, stripped: string[]}}
 */
export function buildChildEnv(env, version, deny = []) {
  const child = { ...env };
  const stripped = [...new Set([...STRIPPED_ENV, ...deny])].filter((name) => name in child);
  for (const name of stripped) {
    delete child[name];
  }
  child[CLIENT_APP_ENV] = `pitwall/${version}`;
  // Without it Claude Code never reports session_state_changed, the only signal that a turn
  // started on its own, for example when a finished background task wakes Claude.
  child[STATE_EVENTS_ENV] = '1';
  return { env: child, stripped };
}

/**
 * A `!` command runs like one typed in a terminal, so it does not get what only tells Claude Code
 * that pitwall drives it.
 * @param {Record<string, string | undefined>} env the environment of the session's Claude Code
 * @returns {Record<string, string | undefined>}
 */
export function buildShellEnv(env) {
  const shell = { ...env };
  delete shell[CLIENT_APP_ENV];
  delete shell[STATE_EVENTS_ENV];
  return shell;
}
