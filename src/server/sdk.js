import {
  archiveSession,
  deleteSession,
  filterEscalatingDefaultMode,
  forkSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
  renameSession,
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
/**
 * Claude Code serves this control request and the SDK wrapper exposes it, but sdk.d.ts does not
 * declare it.
 * @typedef {object} RenameControl
 * @property {(title: string, sessionId?: string) => Promise<void>} [renameSession]
 */
/**
 * The SDK wrapper sends `cancelQueued` as the interrupt's `cancel_queued`, which drops what
 * Claude Code has queued, but sdk.d.ts declares interrupt without arguments. A CLI without the
 * `interrupt_cancel_queued_v1` capability ignores it and answers no `cancelled`.
 * @typedef {object} InterruptControl
 * @property {(options?: {cancelQueued?: boolean}) => Promise<import('@anthropic-ai/claude-agent-sdk').SDKControlInterruptResponse | undefined>} interrupt
 */
/**
 * The SDK wrapper exposes this request, but sdk.d.ts does not declare it. A CLI without the
 * `interrupt_send_now_v1` capability takes it for a plain interrupt.
 * @typedef {object} SendNowControl
 * @property {(uuid: string) => Promise<string | undefined>} [sendQueuedNow]
 */
/**
 * The SDK may drop or rename this experimental request in any release.
 * @typedef {Partial<Pick<Query, 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET'>>} UsageControl
 */
/**
 * What this module adds to the SDK query, so that nothing else names an optional or experimental
 * member.
 * @typedef {object} Capabilities
 * @property {boolean} canRename Claude Code takes the rename control request
 * @property {(title: string, sessionId: string) => Promise<void>} rename
 * @property {(options?: {skipBehaviors?: boolean}) => Promise<Record<string, unknown> | null>} readUsage the plan usage, null when this SDK has no such request
 * @property {boolean} canSendNow this SDK has the request that makes a running turn give way to a queued message
 * @property {(uuid: string) => Promise<void>} sendNow
 */
/** @typedef {AsyncIterable<SDKMessage> & InterruptControl & Pick<Query, 'setPermissionMode' | 'setModel' | 'applyFlagSettings' | 'supportedModels' | 'supportedCommands' | 'getContextUsage' | 'stopTask' | 'close' | 'mcpServerStatus' | 'reconnectMcpServer' | 'toggleMcpServer'> & import('./mcp-auth.js').McpAuthControls & RenameControl & SendNowControl & Capabilities} AgentQuery */
/**
 * @typedef {object} Agent
 * @property {(params: {prompt: AsyncIterable<SDKUserMessage>, options: Options}) => AgentQuery} query
 * @property {(options: Parameters<typeof listSessions>[0]) => ReturnType<typeof listSessions>} listSessions
 * @property {typeof getSessionInfo} getSessionInfo
 * @property {typeof getSessionMessages} getSessionMessages
 * @property {typeof archiveSession} archiveSession
 * @property {typeof unarchiveSession} unarchiveSession
 * @property {typeof renameSession} renameSession
 * @property {typeof deleteSession} deleteSession
 * @property {typeof forkSession} forkSession
 * @property {typeof resolveSettings} resolveSettings
 * @property {typeof filterEscalatingDefaultMode} filterEscalatingDefaultMode
 */

/**
 * @param {Omit<AgentQuery, keyof Capabilities> & UsageControl} raw
 * @returns {AgentQuery}
 */
export function withCapabilities(raw) {
  return Object.assign(raw, {
    canRename: typeof raw.renameSession === 'function',
    async rename(/** @type {string} */ title, /** @type {string} */ sessionId) {
      await raw.renameSession?.(title, sessionId);
    },
    async readUsage(/** @type {{skipBehaviors?: boolean} | undefined} */ options) {
      if (typeof raw.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET !== 'function') {
        return null;
      }
      return raw.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(options);
    },
    canSendNow: typeof raw.sendQueuedNow === 'function',
    async sendNow(/** @type {string} */ uuid) {
      await raw.sendQueuedNow?.(uuid);
    },
  });
}

/** @returns {Agent} */
export function createSdkAgent() {
  return {
    query: (params) => withCapabilities(/** @type {any} */ (query(params))),
    listSessions,
    getSessionInfo,
    getSessionMessages,
    archiveSession,
    unarchiveSession,
    renameSession,
    deleteSession,
    forkSession,
    resolveSettings,
    filterEscalatingDefaultMode,
  };
}
