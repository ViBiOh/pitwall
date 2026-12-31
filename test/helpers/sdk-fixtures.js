import { randomUUID } from 'node:crypto';

/** @typedef {import('@anthropic-ai/claude-agent-sdk').SDKMessage} SDKMessage */

/**
 * @param {unknown} value
 * @returns {SDKMessage}
 */
const asMessage = (value) => /** @type {SDKMessage} */ (value);

const SESSION_ID = '0b7e1c2a-4d5e-4f60-8a71-92b3c4d5e6f7';

/** @param {{sessionId?: string, model?: string, permissionMode?: string, mcpServers?: {name: string, status: string}[], effort?: string | null, capabilities?: string[]}} [options]  effort is left out of the message when undefined */
export function init({
  sessionId = SESSION_ID,
  model = 'claude-test',
  permissionMode = 'default',
  mcpServers = [],
  effort = undefined,
  capabilities = ['interrupt_send_now_v1'],
} = {}) {
  return asMessage({
    type: 'system',
    subtype: 'init',
    uuid: randomUUID(),
    session_id: sessionId,
    model,
    permissionMode,
    ...(effort !== undefined && { effort }),
    mcp_servers: mcpServers,
    tools: [],
    slash_commands: [],
    capabilities,
  });
}

/**
 * What Claude Code says of a message it was sent, which sdk.d.ts does not declare.
 * @param {string} uuid
 * @param {string} state
 */
export const lifecycle = (uuid, state) =>
  asMessage({ type: 'command_lifecycle', command_uuid: uuid, state, session_id: SESSION_ID });

/** @param {{messageId: string, index?: number, chunks: string[], parent?: string | null}} options */
export function streamText({ messageId, index = 0, chunks, parent = null }) {
  /** @param {object} event */
  const wrap = (event) =>
    asMessage({
      type: 'stream_event',
      event,
      parent_tool_use_id: parent,
      uuid: randomUUID(),
      session_id: SESSION_ID,
    });
  return [
    wrap({ type: 'message_start', message: { id: messageId } }),
    wrap({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }),
    ...chunks.map((text) =>
      wrap({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }),
    ),
    wrap({ type: 'content_block_stop', index }),
  ];
}

/** @param {{messageId: string, uuid?: string, parent?: string | null, content: object[], extra?: object}} options */
function assistant({ messageId, uuid = randomUUID(), parent = null, content, extra = {} }) {
  return asMessage({
    type: 'assistant',
    uuid,
    session_id: SESSION_ID,
    parent_tool_use_id: parent,
    message: { id: messageId, role: 'assistant', content, stop_reason: null },
    ...extra,
  });
}

/** @param {{messageId: string, text: string, uuid?: string, parent?: string | null, extra?: object}} options */
export function assistantText({ text, ...rest }) {
  return assistant({ ...rest, content: [{ type: 'text', text }] });
}

/** @param {{messageId: string, uuid?: string, thinking: string}} options */
export function assistantThinking({ thinking, ...rest }) {
  return assistant({ ...rest, content: [{ type: 'thinking', thinking }] });
}

/** @param {{messageId: string, toolUseId: string, name: string, input: object, uuid?: string, parent?: string | null}} options */
export function assistantToolUse({ toolUseId, name, input, ...rest }) {
  return assistant({ ...rest, content: [{ type: 'tool_use', id: toolUseId, name, input }] });
}

/** @param {{toolUseId: string, text?: string, content?: unknown, isError?: boolean, structuredPatch?: unknown, structured?: unknown, uuid?: string}} options structured is the tool_use_result Claude Code attaches */
export function toolResult({
  toolUseId,
  text = '',
  content = text,
  isError = false,
  structuredPatch,
  structured,
  uuid = randomUUID(),
}) {
  return asMessage({
    type: 'user',
    uuid,
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }],
    },
    ...(structuredPatch !== undefined && { tool_use_result: { structuredPatch } }),
    ...(structured !== undefined && { tool_use_result: structured }),
  });
}

/** @param {{subtype?: string, costUsd?: number, queued?: number, errors?: string[], isError?: boolean, text?: string, terminalReason?: string, denials?: object[]}} [options] */
export function result({
  subtype = 'success',
  costUsd = 0.01,
  queued,
  errors,
  isError = false,
  text,
  terminalReason,
  denials = [],
} = {}) {
  return asMessage({
    type: 'result',
    subtype,
    uuid: randomUUID(),
    session_id: SESSION_ID,
    is_error: isError,
    duration_ms: 1200,
    num_turns: 1,
    total_cost_usd: costUsd,
    permission_denials: denials,
    ...(terminalReason !== undefined && { terminal_reason: terminalReason }),
    ...(queued !== undefined && { queued_turn_count: queued }),
    ...(errors && { errors }),
    ...(text !== undefined && { result: text }),
  });
}

/** @param {object} fields */
export const system = (fields) =>
  asMessage({ type: 'system', uuid: randomUUID(), session_id: SESSION_ID, ...fields });

/** @param {{id: string, type?: string, description?: string, runId?: string, ambient?: boolean}[]} tasks */
export const backgroundTasks = (tasks) =>
  system({
    subtype: 'background_tasks_changed',
    tasks: tasks.map(({ id, type = 'local_bash', description = 'sleep 60', runId, ambient }) => ({
      task_id: id,
      task_type: type,
      description,
      ...(runId && { run_id: runId }),
      ...(ambient && { ambient }),
    })),
  });

/** @param {string} state */
export const sessionState = (state) => system({ subtype: 'session_state_changed', state });

/** @param {'allowed' | 'allowed_warning' | 'rejected'} status */
export const rateLimit = (status) =>
  asMessage({
    type: 'rate_limit_event',
    uuid: randomUUID(),
    session_id: SESSION_ID,
    rate_limit_info: { status, rateLimitType: 'five_hour' },
  });

/**
 * What the experimental plan usage request answers.
 * @param {Record<string, unknown> | null} limits  null for an account without plan limits
 */
export function planUsage(limits) {
  return {
    session: {
      total_cost_usd: 0,
      total_api_duration_ms: 0,
      total_duration_ms: 0,
      total_lines_added: 0,
      total_lines_removed: 0,
      model_usage: {},
    },
    subscription_type: limits === null ? null : 'max',
    rate_limits_available: limits !== null,
    rate_limits: limits,
    behaviors: null,
  };
}
