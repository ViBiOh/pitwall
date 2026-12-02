import {
  archiveSession,
  deleteSession,
  filterEscalatingDefaultMode,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
  resolveSettings,
  unarchiveSession,
} from '@anthropic-ai/claude-agent-sdk';

/** @typedef {import('@anthropic-ai/claude-agent-sdk').SDKMessage} SDKMessage */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').SDKUserMessage} SDKUserMessage */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').Options} Options */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').Query} Query */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').CanUseTool} CanUseTool */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').OnElicitation} OnElicitation */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').PermissionResult} PermissionResult */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').HookCallback} HookCallback */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').HookJSONOutput} HookJSONOutput */
/** @typedef {AsyncIterable<SDKMessage> & Pick<Query, 'interrupt' | 'setPermissionMode' | 'setModel' | 'supportedModels' | 'getContextUsage' | 'close' | 'mcpServerStatus' | 'reconnectMcpServer' | 'toggleMcpServer'> & import('./mcp-auth.js').McpAuthControls} AgentQuery */
/**
 * @typedef {object} Agent
 * @property {(params: {prompt: AsyncIterable<SDKUserMessage>, options: Options}) => AgentQuery} query
 * @property {(options: Parameters<typeof listSessions>[0]) => ReturnType<typeof listSessions>} listSessions
 * @property {typeof getSessionInfo} getSessionInfo
 * @property {typeof getSessionMessages} getSessionMessages
 * @property {typeof archiveSession} archiveSession
 * @property {typeof unarchiveSession} unarchiveSession
 * @property {typeof deleteSession} deleteSession
 * @property {typeof resolveSettings} resolveSettings
 * @property {typeof filterEscalatingDefaultMode} filterEscalatingDefaultMode
 */

/** @returns {Agent} */
export function createSdkAgent() {
  return {
    query,
    listSessions,
    getSessionInfo,
    getSessionMessages,
    archiveSession,
    unarchiveSession,
    deleteSession,
    resolveSettings,
    filterEscalatingDefaultMode,
  };
}
