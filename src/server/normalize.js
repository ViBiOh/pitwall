import { MILLIS_PER_SECOND } from './constants.js';
import { parseFileBlock } from './attachments.js';
import { imageMeta, isImageMediaType } from './images.js';
import { blankShellResult } from './shell-result.js';
import { parseShellText } from './shell-tags.js';
import { clipTaskText, createTaskTracker } from './tasks.js';

/** @typedef {import('./sdk.js').SDKMessage} SDKMessage */
/** @typedef {Extract<SDKMessage, {type: 'stream_event'}>} StreamMessage */
/** @typedef {Extract<SDKMessage, {type: 'result'}>} ResultMessage */
/** @typedef {Extract<SDKMessage, {type: 'system'}>} SystemMessage */
/**
 * The assistant and user messages as the SDK streams them and as the history functions return
 * them. History only has the raw API message, hence the loose `message`.
 * @typedef {object} ApiMessage
 * @property {'assistant' | 'user'} type
 * @property {string} uuid
 * @property {unknown} message
 * @property {string | null} [parent_tool_use_id]
 * @property {string[]} [supersedes]
 * @property {string} [error]
 * @property {boolean} [isSynthetic]
 * @property {boolean} [is_meta] undeclared by the SDK, which sets it on history it injected itself
 * @property {{kind: string}} [origin]
 * @property {unknown} [tool_use_result]
 */
/**
 * What becomes of a message Claude Code was sent. The SDK passes it on without declaring it.
 * @typedef {object} LifecycleMessage
 * @property {'command_lifecycle'} type
 * @property {string} command_uuid the uuid the message was sent with
 * @property {string} state 'queued', then 'started' once Claude reads it, then 'completed' or 'cancelled'
 */
/**
 * @typedef {object} ContentBlock
 * @property {string} type
 * @property {string} [text]
 * @property {string} [thinking]
 * @property {string} [id]
 * @property {string} [name]
 * @property {Record<string, unknown>} [input]
 * @property {string} [tool_use_id]
 * @property {unknown} [content]
 * @property {boolean} [is_error]
 * @property {{type?: string, media_type?: string, data?: string}} [source]
 */
/** @typedef {import('./event-log.js').EventInput} EventInput */
/** @typedef {import('../protocol.js').ProgressData} ProgressData */
/**
 * @typedef {{kind: 'event', event: EventInput}
 *   | {kind: 'progress', data: ProgressData}
 *   | {kind: 'tasks', tasks: import('../protocol.js').BackgroundTask[]}
 *   | {kind: 'meta', sdkSessionId?: string, model?: string, effort?: string | null, permissionMode?: string}
 *   | {kind: 'turn', ok: boolean, queuedTurnCount: number | null, costUsd: number | null}
 *   | {kind: 'state', state: string}
 *   | {kind: 'delivery', uuid: string, queued: boolean}
 *   | {kind: 'working'}
 *   | {kind: 'rate_limit'}} Output
 */

const API_ERRORS = new Map([
  [
    'authentication_failed',
    'Authentication failed. Check that Claude Code is signed in (run `claude -p hi`).',
  ],
  ['rate_limit', 'Rate limited.'],
  ['overloaded', 'API overloaded.'],
  ['max_output_tokens', 'Response hit the output token limit.'],
]);

const ABORTED_REASONS = new Set(['aborted_streaming', 'aborted_tools']);

/**
 * @param {EventInput} partial
 * @returns {Output}
 */
const asEvent = (partial) => ({ kind: 'event', event: partial });

/**
 * @param {'info' | 'warn' | 'error'} level
 * @param {string} text
 * @returns {Output}
 */
const notice = (level, text) => asEvent({ type: 'notice', level, text });

/**
 * @param {unknown} message
 * @returns {ContentBlock[]}
 */
function blocksOf(message) {
  const content = /** @type {{content?: unknown} | null} */ (message)?.content;
  return Array.isArray(content) ? content : [];
}

/**
 * @param {unknown} content
 * @param {{omitImages?: boolean}} [options]
 */
function joinText(content, { omitImages = false } = {}) {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((/** @type {ContentBlock | null} */ block) => {
      if (block?.type === 'text') {
        return String(block.text ?? '');
      }
      return block?.type === 'image' && !omitImages ? '[image]' : null;
    })
    .filter((part) => part !== null)
    .join('\n');
}

/**
 * @param {ContentBlock | null} block
 * @returns {import('../protocol.js').FileMeta | null}
 */
const fileOfBlock = (block) =>
  block?.type === 'text' ? parseFileBlock(String(block.text ?? '')) : null;

/**
 * The images a user message shows, in order: their position is the index the UI asks for.
 * @param {unknown} message the API message of a transcript entry
 * @returns {import('../protocol.js').ImageAttachment[]} only inline base64 images, whose size is known
 */
export function inlineImages(message) {
  return blocksOf(message).flatMap(({ type, source }) =>
    type === 'image' &&
    source?.type === 'base64' &&
    isImageMediaType(source.media_type) &&
    typeof source.data === 'string'
      ? [{ mediaType: source.media_type, data: source.data }]
      : [],
  );
}

/** @param {unknown} value */
function isPatch(value) {
  const numbers = ['oldStart', 'oldLines', 'newStart', 'newLines'];
  return (
    Array.isArray(value) &&
    value.every(
      (hunk) =>
        hunk !== null &&
        typeof hunk === 'object' &&
        numbers.every((key) => Number.isFinite(hunk[key])) &&
        Array.isArray(hunk.lines) &&
        hunk.lines.every((/** @type {unknown} */ line) => typeof line === 'string'),
    )
  );
}

/**
 * @param {unknown} structured
 * @returns {string | null} the task id of an Agent or Workflow launched in the background, or of a backgrounded Bash command
 */
function backgroundTaskOf(structured) {
  const fields =
    /** @type {{status?: unknown, agentId?: unknown, taskId?: unknown, backgroundTaskId?: unknown} | null | undefined} */ (
      structured
    );
  const launched = fields?.status === 'async_launched' || fields?.status === 'remote_launched';
  const taskId = launched ? (fields?.agentId ?? fields?.taskId) : fields?.backgroundTaskId;
  return typeof taskId === 'string' ? taskId : null;
}

/** @param {string} priority */
const noticeLevel = (priority) => (priority === 'low' || priority === 'medium' ? 'info' : 'warn');

/**
 * @param {{mode: 'live' | 'history', now?: () => number, onIgnored?: (what: string) => void}} options
 */
export function createNormalizer({ mode, now = Date.now, onIgnored = () => {} }) {
  const tasks = createTaskTracker({ now });
  /** @type {Map<string, string[]>} */
  const blockQueues = new Map();
  let currentMessageId = '';
  // Claude Code writes the output of a `!` command as a message of its own after the command
  /** @type {string | null} */
  let shellAwaitingOutput = null;

  /**
   * @param {StreamMessage} msg
   * @returns {Output[]}
   */
  function onStreamEvent(msg) {
    const stream = msg.event;
    if (msg.parent_tool_use_id) {
      return [];
    }
    if (stream.type === 'message_start') {
      currentMessageId = stream.message.id;
    } else if (stream.type === 'content_block_start' && stream.content_block.type === 'text') {
      const queue = blockQueues.get(currentMessageId) ?? [];
      queue.push(`${currentMessageId}:${stream.index}`);
      blockQueues.set(currentMessageId, queue);
    } else if (stream.type === 'content_block_delta' && stream.delta.type === 'text_delta') {
      return [
        asEvent({
          type: 'text_delta',
          blockId: `${currentMessageId}:${stream.index}`,
          parentToolUseId: null,
          text: stream.delta.text,
        }),
      ];
    }
    return [];
  }

  /**
   * @param {ApiMessage} msg
   * @param {number} index
   */
  function textBlockId(msg, index) {
    if (mode === 'history') {
      return `${msg.uuid}:${index}`;
    }
    const messageId = /** @type {{id: string}} */ (msg.message).id;
    return blockQueues.get(messageId)?.shift() ?? `${messageId}:${msg.uuid}`;
  }

  /**
   * @param {ApiMessage} msg
   * @returns {Output[]}
   */
  function onAssistant(msg) {
    /** @type {Output[]} */
    const out = [];
    const parentToolUseId = msg.parent_tool_use_id ?? null;
    if (msg.supersedes && msg.supersedes.length > 0) {
      out.push(asEvent({ type: 'retract', uuids: msg.supersedes }));
    }
    if (msg.error) {
      out.push(notice('error', API_ERRORS.get(msg.error) ?? `API error: ${msg.error}`));
    }
    // Claude Code can run a turn without reporting session_state_changed, as when it takes a
    // message queued while the previous turn was ending, so the main thread speaking proves it
    if (parentToolUseId === null) {
      out.push({ kind: 'working' });
    }
    for (const [index, block] of blocksOf(msg.message).entries()) {
      if (block.type === 'text') {
        const blockId = textBlockId(msg, index);
        if (block.text) {
          out.push(
            asEvent({ type: 'text', blockId, parentToolUseId, uuid: msg.uuid, text: block.text }),
          );
        }
      } else if (block.type === 'thinking' && block.thinking) {
        const messageId = /** @type {{id?: string}} */ (msg.message).id;
        out.push(
          asEvent({
            type: 'thinking',
            blockId: mode === 'history' ? `${msg.uuid}:${index}` : `${messageId}:${msg.uuid}`,
            parentToolUseId,
            uuid: msg.uuid,
            text: block.thinking,
          }),
        );
      } else if (block.type === 'tool_use') {
        out.push(
          asEvent({
            type: 'tool_use',
            toolUseId: block.id,
            parentToolUseId,
            uuid: msg.uuid,
            name: block.name,
            input: block.input ?? {},
          }),
        );
      }
    }
    return out;
  }

  /**
   * @param {ApiMessage} msg
   * @returns {Output[]}
   */
  function onUser(msg) {
    const { content } = /** @type {{content?: unknown}} */ (msg.message ?? {});
    const blocks = blocksOf(msg.message);
    const results = blocks.filter((block) => block.type === 'tool_result');
    if (results.length > 0) {
      const structured = results.length === 1 ? msg.tool_use_result : undefined;
      const patch = /** @type {{structuredPatch?: unknown} | undefined} */ (structured)
        ?.structuredPatch;
      return results.map((block) =>
        asEvent({
          type: 'tool_result',
          toolUseId: block.tool_use_id,
          uuid: msg.uuid,
          isError: !!block.is_error,
          text: joinText(block.content),
          patch: isPatch(patch) ? patch : null,
          backgroundTaskId: backgroundTaskOf(structured),
        }),
      );
    }
    const files = blocks.map(fileOfBlock).filter((file) => file !== null);
    const typed = Array.isArray(content)
      ? content.filter((/** @type {ContentBlock | null} */ block) => fileOfBlock(block) === null)
      : content;
    const text = joinText(typed, { omitImages: true });
    const images = inlineImages(msg.message).map(imageMeta);
    // Only what the user typed is a bubble: in history, the summary a compaction leaves and the
    // report of another agent are user messages too
    if (
      mode === 'live' ||
      msg.isSynthetic ||
      msg.is_meta ||
      msg.origin?.kind === 'peer' ||
      (text === '' && images.length === 0 && files.length === 0)
    ) {
      return [];
    }
    const shell = images.length === 0 && files.length === 0 ? parseShellText(text) : null;
    if (shell) {
      return shellEvents(msg.uuid, shell);
    }
    shellAwaitingOutput = null;
    return [
      asEvent({
        type: 'user',
        uuid: msg.uuid,
        text,
        ...(images.length > 0 && { images }),
        ...(files.length > 0 && { files }),
      }),
    ];
  }

  /**
   * @param {string} uuid
   * @param {NonNullable<ReturnType<typeof parseShellText>>} shell
   * @returns {Output[]}
   */
  function shellEvents(uuid, { command, output }) {
    /** @type {Output[]} */
    const out = [];
    let shellUuid = uuid;
    if (command === null) {
      shellUuid = shellAwaitingOutput ?? uuid;
    } else {
      out.push(asEvent({ type: 'shell', uuid, command }));
    }
    shellAwaitingOutput = command !== null && output === null ? uuid : null;
    if (output) {
      out.push(
        asEvent({
          type: 'shell_result',
          uuid: shellUuid,
          ...blankShellResult(output),
        }),
      );
    }
    return out;
  }

  /**
   * @param {ResultMessage} msg
   * @param {boolean} passed
   * @returns {string[]}
   */
  function resultErrors(msg, passed) {
    if (msg.subtype !== 'success') {
      return msg.errors;
    }
    // A failed success result carries its reason as the result text
    return !passed && typeof msg.result === 'string' && msg.result !== '' ? [msg.result] : [];
  }

  /**
   * Auto mode flags a turn that answered when it refused a call it could not check, and the
   * result then holds that answer, not an error
   * @param {ResultMessage} msg
   */
  function answeredDespiteUnchecked(msg) {
    return (
      msg.subtype === 'success' &&
      msg.terminal_reason === 'completed' &&
      msg.permission_denials.some((denial) => denial.auto_mode_unchecked !== undefined)
    );
  }

  /**
   * @param {ResultMessage} msg
   * @returns {Output[]}
   */
  function onResult(msg) {
    blockQueues.clear();
    currentMessageId = '';
    const costUsd = typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : null;
    const passed = msg.subtype === 'success' && (!msg.is_error || answeredDespiteUnchecked(msg));
    return [
      { kind: 'turn', ok: passed, queuedTurnCount: msg.queued_turn_count ?? null, costUsd },
      asEvent({
        type: 'turn_end',
        ok: passed,
        // A turn that gives way to a queued message ends as an error, though nothing failed
        subtype:
          !passed && ABORTED_REASONS.has(msg.terminal_reason ?? '') ? 'interrupted' : msg.subtype,
        durationMs: msg.duration_ms ?? 0,
        costUsd,
        numTurns: msg.num_turns ?? 0,
        errors: resultErrors(msg, passed),
      }),
    ];
  }

  /**
   * @param {SystemMessage} msg
   * @returns {Output[]}
   */
  function onSystem(msg) {
    switch (msg.subtype) {
      case 'init':
        return [
          {
            kind: 'meta',
            sdkSessionId: msg.session_id,
            model: msg.model,
            effort: msg.effort,
            permissionMode: msg.permissionMode,
          },
        ];
      case 'status': {
        /** @type {Output[]} */
        const out = [];
        if (msg.permissionMode) {
          out.push({ kind: 'meta', permissionMode: msg.permissionMode });
        }
        if (msg.status === 'compacting') {
          out.push(notice('info', 'Compacting conversation…'));
        }
        return out;
      }
      case 'compact_boundary':
        return [notice('info', 'Conversation compacted')];
      case 'background_tasks_changed':
      case 'task_progress':
      case 'task_updated': {
        const list = tasks.apply(msg);
        return list ? [{ kind: 'tasks', tasks: list }] : [];
      }
      case 'task_notification':
        return msg.ambient || msg.skip_transcript
          ? []
          : [
              notice(
                msg.status === 'completed' ? 'info' : 'warn',
                `Background task ${msg.status}: ${clipTaskText(msg.summary)}`,
              ),
            ];
      // background_tasks_changed lists every task, so the start edge adds nothing; hook events
      // are only traced.
      case 'task_started':
      case 'hook_started':
      case 'hook_progress':
      case 'hook_response':
        return [];
      case 'api_retry': {
        const seconds = Math.round(msg.retry_delay_ms / MILLIS_PER_SECOND);
        return [
          notice(
            'warn',
            `API error ${msg.error_status ?? 'unknown'}; retrying in ${seconds}s (${msg.attempt}/${msg.max_retries})`,
          ),
        ];
      }
      case 'local_command_output':
        return [
          asEvent({
            type: 'text',
            blockId: msg.uuid,
            uuid: msg.uuid,
            parentToolUseId: null,
            text: msg.content,
          }),
        ];
      case 'notification':
        return [notice(noticeLevel(msg.priority), msg.text)];
      case 'session_state_changed':
        return [{ kind: 'state', state: msg.state }];
      case 'informational':
        if (msg.level === 'info') {
          return [];
        }
        return [notice(msg.level === 'warning' ? 'warn' : 'info', msg.content)];
      case 'model_refusal_fallback':
        return [
          notice(
            'warn',
            `${msg.original_model} refused the request; retrying on ${msg.fallback_model}`,
          ),
        ];
      case 'model_refusal_no_fallback':
        return [notice('error', msg.content)];
      case 'permission_denied':
        return [notice('warn', `Permission denied for ${msg.tool_name}: ${msg.message}`)];
      case 'session_writes_lost':
        return [
          notice(
            'error',
            `Claude Code could not save ${msg.lost.join(' and ')} (${msg.error_code})`,
          ),
        ];
      case 'mirror_error':
        return [notice('warn', `Transcript mirror error: ${msg.error}`)];
      default:
        onIgnored(`system/${/** @type {{subtype: string}} */ (msg).subtype}`);
        return [];
    }
  }

  /**
   * @param {Extract<SDKMessage, {type: 'auth_status'}>} msg
   * @returns {Output[]}
   */
  function onAuthStatus(msg) {
    if (msg.error) {
      return [notice('error', msg.error)];
    }
    const lines = msg.output.join('\n');
    return lines === '' ? [] : [notice('info', lines)];
  }

  return {
    /**
     * @param {SDKMessage | ApiMessage | LifecycleMessage} msg
     * @returns {Output[]}
     */
    push(msg) {
      switch (msg.type) {
        case 'stream_event':
          return onStreamEvent(msg);
        case 'assistant':
          return onAssistant(/** @type {ApiMessage} */ (msg));
        case 'user':
          return onUser(/** @type {ApiMessage} */ (msg));
        case 'result':
          return onResult(msg);
        case 'system':
          return onSystem(msg);
        case 'auth_status':
          return onAuthStatus(msg);
        case 'tool_progress':
          return [
            {
              kind: 'progress',
              data: { toolUseId: msg.tool_use_id, elapsedSeconds: msg.elapsed_time_seconds },
            },
          ];
        case 'rate_limit_event':
          return [{ kind: 'rate_limit' }];
        case 'command_lifecycle':
          return [{ kind: 'delivery', uuid: msg.command_uuid, queued: msg.state === 'queued' }];
        default:
          return [];
      }
    },
  };
}
