import { PERMISSION_HOOK_TIMEOUT_SECONDS, SETTING_SOURCES, asClaudeEffort } from './constants.js';
import { buildDenyRules, buildSandboxDenyRead } from './deny-rules.js';

/**
 * The options of the Claude Code query of one session.
 * @param {object} deps
 * @param {string} deps.sessionId
 * @param {boolean} deps.resume
 * @param {string} deps.cwd
 * @param {Record<string, string | undefined>} deps.env
 * @param {Parameters<typeof buildDenyRules>[0] & {allowBypass: boolean, claudePath: string | null}} deps.config
 * @param {import('../protocol.js').PermissionMode} deps.permissionMode
 * @param {import('../protocol.js').EffortLevel} deps.effort
 * @param {Pick<ReturnType<typeof import('./permission-broker.js').createPermissionBroker>, 'canUseTool' | 'onElicitation' | 'onPreToolUse' | 'onPermissionDenied'>} deps.broker
 * @param {(data: string) => void} deps.stderr
 * @returns {import('./sdk.js').Options}
 */
export function buildQueryOptions({
  sessionId,
  resume,
  cwd,
  env,
  config,
  permissionMode,
  effort,
  broker,
  stderr,
}) {
  return {
    cwd,
    env,
    settingSources: [...SETTING_SOURCES],
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    includePartialMessages: true,
    includeHookEvents: true,
    agentProgressSummaries: true,
    permissionMode,
    effort: asClaudeEffort(effort),
    disallowedTools: buildDenyRules(config),
    sandbox: { filesystem: { denyRead: buildSandboxDenyRead(config) } },
    allowDangerouslySkipPermissions: config.allowBypass,
    canUseTool: broker.canUseTool,
    onElicitation: broker.onElicitation,
    hooks: {
      PreToolUse: [{ hooks: [broker.onPreToolUse] }],
      PermissionDenied: [
        { hooks: [broker.onPermissionDenied], timeout: PERMISSION_HOOK_TIMEOUT_SECONDS },
      ],
    },
    stderr,
    ...(resume ? { resume: sessionId } : { sessionId }),
    ...(config.claudePath && { pathToClaudeCodeExecutable: config.claudePath }),
  };
}
