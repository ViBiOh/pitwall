import { createHash, randomUUID } from 'node:crypto';
import { PI_CUSTOM_MESSAGE_MAX_CHARS } from './constants.js';
import { imageMeta, isImageMediaType } from './images.js';
import { isRecord } from './record.js';
import { blankShellResult } from './shell-result.js';
import { parseShellText } from './shell-tags.js';
import { cleanText } from './text.js';

/** @typedef {import('./normalize.js').Output} Output */
/** @typedef {import('./event-log.js').EventInput} EventInput */
/** @typedef {Record<string, unknown>} PiRecord */
/** @typedef {{entryId: string, message: unknown}} PiHistoryEntry  a message of a session file and the id of its entry */

/**
 * Subagent extensions (pi-subagents, and others sharing its `agent`, `task` and `async` arguments)
 * run in the background unless `async` is false. A call without a task (listing, steering,
 * cancelling) keeps its own card.
 * @param {Record<string, unknown>} args
 */
function subagentCard({ agent, task, tasks, label, async, ...rest }) {
  const runs = Array.isArray(tasks) ? tasks.filter(isRecord) : [{ agent, task }];
  const prompts = runs.filter((run) => typeof run.task === 'string');
  if (prompts.length === 0) {
    return null;
  }
  const agents = [...new Set(prompts.map((run) => textOf(run.agent)).filter(Boolean))];
  const prompt =
    prompts.length === 1
      ? textOf(prompts[0].task)
      : prompts.map((run) => `**${textOf(run.agent)}**\n\n${textOf(run.task)}`).join('\n\n');
  return {
    name: 'Agent',
    input: {
      ...rest,
      description: label,
      subagent_type: agents.join(', '),
      prompt,
      run_in_background: async === false ? undefined : true,
    },
  };
}

/**
 * pi names its built in tools in lower case and with its own arguments; the ones whose arguments
 * map onto a card of the page show as that card.
 * @type {Record<string, (args: Record<string, unknown>) => {name: string, input: Record<string, unknown>} | null>}
 */
const TOOL_CARDS = {
  bash: ({ command, timeout }) => ({ name: 'Bash', input: { command, timeout } }),
  read: ({ path, offset, limit }) => ({ name: 'Read', input: { file_path: path, offset, limit } }),
  write: ({ path, content }) => ({ name: 'Write', input: { file_path: path, content } }),
  edit: ({ path, edits }) => ({
    name: 'MultiEdit',
    input: {
      file_path: path,
      edits: (Array.isArray(edits) ? edits : []).filter(isRecord).map((edit) => ({
        old_string: edit.oldText,
        new_string: edit.newText,
      })),
    },
  }),
  grep: (args) => ({ name: 'Grep', input: args }),
  find: (args) => ({ name: 'Glob', input: args }),
  ls: (args) => ({ name: 'LS', input: args }),
  subagent: subagentCard,
  // The question tool of rpiv-ask-user-question takes the arguments of Claude Code's
  ask_user_question: (args) => ({ name: 'AskUserQuestion', input: args }),
};

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * The hunks of the unified patch pi's edit tool leaves in the details of its result.
 * @param {unknown} details
 * @returns {import('../protocol.js').PatchHunk[] | null}
 */
function editPatch(details) {
  if (!isRecord(details) || typeof details.patch !== 'string') {
    return null;
  }
  /** @type {import('../protocol.js').PatchHunk[]} */
  const hunks = [];
  for (const line of details.patch.split('\n')) {
    const header = HUNK_RE.exec(line);
    const hunk = hunks.at(-1);
    if (header) {
      const [, oldStart, oldLines = '1', newStart, newLines = '1'] = header;
      hunks.push({
        oldStart: Number(oldStart),
        oldLines: Number(oldLines),
        newStart: Number(newStart),
        newLines: Number(newLines),
        lines: [],
      });
    } else if (hunk && /^[ +-]/.test(line)) {
      hunk.lines.push(line);
    }
  }
  return hunks.length > 0 ? hunks : null;
}

/** @param {EventInput} event */
const asEvent = (event) => /** @type {Output} */ ({ kind: 'event', event });

/**
 * @param {'info' | 'warn' | 'error'} level
 * @param {string} text
 */
const notice = (level, text) => asEvent({ type: 'notice', level, text });

/** @param {unknown} value */
const textOf = (value) => (typeof value === 'string' ? value : '');

/** @param {unknown} content a message content, text or a list of blocks */
function blocksOf(content) {
  if (typeof content === 'string') {
    return [{ type: 'text', text: content }];
  }
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

/** @param {unknown} content */
function joinText(content) {
  return blocksOf(content)
    .filter((block) => block.type === 'text')
    .map((block) => textOf(block.text))
    .join('\n\n');
}

/**
 * @param {unknown} content
 * @returns {{mediaType: import('../protocol.js').ImageMediaType, data: string}[]} the images of a
 * message, in the order the page numbers them
 */
export function piImages(content) {
  return blocksOf(content)
    .filter((block) => block.type === 'image' && isImageMediaType(block.mimeType))
    .map((block) => ({
      mediaType: /** @type {import('../protocol.js').ImageMediaType} */ (block.mimeType),
      data: textOf(block.data),
    }));
}

/**
 * An entry always gets the same UUID, so the page can ask again for an image of its message.
 * @param {string} entryId
 */
export function entryUuid(entryId) {
  const hex = createHash('sha256').update(entryId).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** @param {unknown} usage */
function costOf(usage) {
  const total = isRecord(usage) && isRecord(usage.cost) ? usage.cost.total : null;
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : 0;
}

/**
 * Turns the events of one pi process in RPC mode into what a live session applies. pi runs every
 * message queued during a run inside that run, then settles.
 * @param {object} deps
 * @param {() => number} deps.now
 * @param {(what: string) => void} deps.onIgnored
 */
export function createPiNormalizer({ now, onIgnored }) {
  let messageCount = 0;
  let blockPrefix = '';
  let messageUuid = '';
  let runStartedAt = 0;
  let turnCount = 0;
  let queued = 0;
  let costUsd = 0;
  /** @type {string | null} */
  let stopReason = null;
  /** @type {string | null} */
  let errorMessage = null;

  function startMessage() {
    messageCount += 1;
    blockPrefix = `pi${messageCount}`;
    messageUuid = randomUUID();
  }

  /**
   * @param {PiRecord} message
   * @returns {Output[]}
   */
  function assistantEvents(message) {
    /** @type {Output[]} */
    const out = [];
    blocksOf(message.content).forEach((block, index) => {
      const blockId = `${blockPrefix}:${index}`;
      const base = { blockId, parentToolUseId: null, uuid: messageUuid };
      if (block.type === 'text' && textOf(block.text) !== '') {
        out.push(asEvent({ type: 'text', ...base, text: textOf(block.text) }));
      } else if (block.type === 'thinking' && textOf(block.thinking) !== '') {
        out.push(asEvent({ type: 'thinking', ...base, text: textOf(block.thinking) }));
      } else if (block.type === 'toolCall' && typeof block.id === 'string') {
        const args = isRecord(block.arguments) ? block.arguments : {};
        const name = textOf(block.name);
        const card = TOOL_CARDS[name]?.(args) ?? { name, input: args };
        out.push(
          asEvent({
            type: 'tool_use',
            toolUseId: block.id,
            parentToolUseId: null,
            uuid: messageUuid,
            ...card,
          }),
        );
      }
    });
    if (message.stopReason === 'error') {
      out.push(notice('error', textOf(message.errorMessage) || 'The model answered with an error'));
    }
    return out;
  }

  /** @param {PiRecord} message */
  function toolResultEvent(message) {
    return asEvent({
      type: 'tool_result',
      toolUseId: textOf(message.toolCallId),
      uuid: randomUUID(),
      isError: message.isError === true,
      text: joinText(message.content),
      patch: message.toolName === 'edit' ? editPatch(message.details) : null,
      backgroundTaskId: null,
    });
  }

  /**
   * A message the session sent, read back from its session file.
   * @param {PiRecord} message
   * @param {string} uuid
   * @returns {Output[]}
   */
  function userEvents(message, uuid) {
    const text = joinText(message.content);
    const images = piImages(message.content).map(imageMeta);
    const shell = images.length === 0 ? parseShellText(text) : null;
    if (shell?.command) {
      return [
        asEvent({ type: 'shell', uuid, command: shell.command }),
        ...(shell.output
          ? [asEvent({ type: 'shell_result', uuid, ...blankShellResult(shell.output) })]
          : []),
      ];
    }
    if (text === '' && images.length === 0) {
      return [];
    }
    return [asEvent({ type: 'user', uuid, text, ...(images.length > 0 && { images }) })];
  }

  /**
   * A message an extension adds to the context, such as the report of a finished subagent, shown
   * when the extension asks for it.
   * @param {PiRecord} message
   * @returns {Output[]}
   */
  function customEvents(message) {
    if (message.display !== true) {
      return [];
    }
    const content = Array.isArray(message.content)
      ? message.content
          .filter(isRecord)
          .map((block) => (block.type === 'text' ? textOf(block.text) : ''))
          .join(' ')
      : textOf(message.content);
    const text = cleanText(content, PI_CUSTOM_MESSAGE_MAX_CHARS);
    return text === '' ? [] : [asEvent({ type: 'notice', level: 'info', text })];
  }

  /**
   * @param {PiRecord} message
   * @returns {Output[]}
   */
  function messageEnd(message) {
    if (message.role === 'assistant') {
      costUsd += costOf(message.usage);
      stopReason = textOf(message.stopReason);
      errorMessage = textOf(message.errorMessage) || null;
      return assistantEvents(message);
    }
    if (message.role === 'toolResult') {
      return [toolResultEvent(message)];
    }
    if (message.role === 'custom') {
      return customEvents(message);
    }
    // The session logs what it sends itself
    return [];
  }

  /** @returns {Output[]} */
  function agentEnd() {
    const passed = stopReason !== 'error' && stopReason !== 'aborted';
    return [
      { kind: 'turn', ok: passed, queuedTurnCount: queued, costUsd },
      asEvent({
        type: 'turn_end',
        ok: passed,
        subtype: passed ? 'success' : (stopReason ?? 'error'),
        durationMs: Math.max(0, now() - runStartedAt),
        costUsd,
        numTurns: turnCount,
        errors: errorMessage === null ? [] : [errorMessage],
      }),
    ];
  }

  return {
    /**
     * @param {PiRecord} record an event of the RPC stream
     * @returns {Output[]}
     */
    push(record) {
      const message = isRecord(record.message) ? record.message : null;
      switch (record.type) {
        case 'agent_start':
          runStartedAt = now();
          turnCount = 0;
          stopReason = null;
          errorMessage = null;
          return [{ kind: 'state', state: 'running' }];
        case 'turn_end':
          turnCount += 1;
          return [];
        case 'message_start':
          if (message?.role === 'assistant') {
            startMessage();
          }
          return [];
        case 'message_update': {
          const update = isRecord(record.assistantMessageEvent) ? record.assistantMessageEvent : {};
          if (update.type !== 'text_delta' || textOf(update.delta) === '') {
            return [];
          }
          return [
            asEvent({
              type: 'text_delta',
              blockId: `${blockPrefix}:${update.contentIndex}`,
              parentToolUseId: null,
              text: textOf(update.delta),
            }),
          ];
        }
        case 'message_end':
          return message ? messageEnd(message) : [];
        case 'agent_end':
          return record.willRetry === true ? [] : agentEnd();
        case 'agent_settled':
          return [{ kind: 'state', state: 'idle' }];
        case 'queue_update':
          queued =
            (Array.isArray(record.steering) ? record.steering.length : 0) +
            (Array.isArray(record.followUp) ? record.followUp.length : 0);
          return [];
        case 'thinking_level_changed':
          return [{ kind: 'meta', effort: textOf(record.level) }];
        case 'auto_retry_start':
          return [
            notice(
              'warn',
              `Retrying (attempt ${record.attempt} of ${record.maxAttempts}): ${textOf(record.errorMessage)}`,
            ),
          ];
        case 'auto_retry_end':
          return record.success === true
            ? []
            : [notice('error', textOf(record.finalError) || 'The retries failed')];
        case 'compaction_start':
          return [notice('info', 'Compacting the conversation')];
        case 'compaction_end':
          if (typeof record.errorMessage === 'string') {
            return [notice('warn', `Compaction failed: ${record.errorMessage}`)];
          }
          return record.aborted === true ? [] : [notice('info', 'Conversation compacted')];
        case 'extension_error':
          return [notice('warn', `A pi extension failed: ${textOf(record.error)}`)];
        default:
          onIgnored(textOf(record.type) || 'a record without a type');
          return [];
      }
    },

    /**
     * The transcript of a restored session, from get_messages.
     * @param {unknown[]} messages
     * @returns {Output[]}
     */
    /** @param {PiHistoryEntry[]} entries */
    history(entries) {
      return entries.flatMap(({ entryId, message }) => {
        if (!isRecord(message)) {
          return [];
        }
        if (message.role === 'user') {
          return userEvents(message, entryUuid(entryId));
        }
        if (message.role === 'assistant') {
          startMessage();
          return assistantEvents(message);
        }
        if (message.role === 'custom') {
          return customEvents(message);
        }
        return message.role === 'toolResult' ? [toolResultEvent(message)] : [];
      });
    },

    /** @param {number} total what the session file says was spent, which turns add to */
    startCost(total) {
      costUsd = total;
    },
  };
}
