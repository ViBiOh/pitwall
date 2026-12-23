/** @typedef {import('../../../protocol.js').SessionEvent} SessionEvent */
/** @typedef {import('../../../protocol.js').PermissionRequest} PermissionRequest */
/** @typedef {import('../../../protocol.js').PatchHunk} PatchHunk */
/** @typedef {import('../../../protocol.js').ResetData} ResetData */
/** @typedef {import('../../../protocol.js').ProgressData} ProgressData */
/** @typedef {import('./attachment-types.js').ImageInfo} ImageInfo */
/** @typedef {import('../../../protocol.js').FileMeta} FileMeta */
/** @typedef {{key: string, rev: number}} ItemBase */
/** @typedef {ItemBase & {kind: 'user', uuid: string, text: string, images: ImageInfo[], files: FileMeta[], ts: number}} UserItem */
/** @typedef {ItemBase & {kind: 'text', uuid: string|null, text: string, streaming: boolean, parentToolUseId: string|null}} TextItem */
/** @typedef {ItemBase & {kind: 'thinking', uuid: string, text: string}} ThinkingItem */
/** @typedef {{isError: boolean, text: string, patch: PatchHunk[]|null, truncated: boolean, backgroundTaskId: string|null}} ToolResult */
/**
 * @typedef {ItemBase & {kind: 'tool', uuid: string|null, toolUseId: string, name: string,
 *   input: Record<string, unknown>, parentToolUseId: string|null, result: ToolResult|null,
 *   requestId: string|null, decision: 'allow'|'deny'|'cancelled'|null, scope: 'once'|'session'|null,
 *   progressSeconds: number|null, children: string[], truncated: boolean}} ToolItem
 */
/** @typedef {ItemBase & {kind: 'notice', level: 'info'|'warn'|'error', text: string}} NoticeItem */
/** @typedef {ItemBase & {kind: 'turn', ok: boolean, subtype: string, durationMs: number, costUsd: number|null, errors: string[]}} TurnItem */
/** @typedef {{stdout: string, stderr: string, exitCode: number|null, signal: string|null, timedOut: boolean, cancelled: boolean, truncated: boolean, durationMs: number}} ShellResult */
/** @typedef {ItemBase & {kind: 'shell', uuid: string, command: string, result: ShellResult|null, ts: number}} ShellItem  result is null while the command waits or runs */
/** @typedef {UserItem|TextItem|ThinkingItem|ToolItem|NoticeItem|TurnItem|ShellItem} Item */
/** @typedef {{request: PermissionRequest, truncated: boolean, resolution: {decision: string, scope: string|null}|null}} PermissionEntry */
/**
 * @typedef {object} Transcript
 * @property {string} sessionId
 * @property {string|null} cwd  working directory, known for transcripts loaded from history only
 * @property {string|null} harness  id of the HarnessInfo the session ran on, known for transcripts loaded from history only
 * @property {number} lastSeq
 * @property {boolean} trimmed
 * @property {string[]} order
 * @property {Record<string, Item>} items
 * @property {Record<string, PermissionEntry>} permissions
 * @property {string[]} pending
 * @property {string[]} streaming keys of text items still receiving deltas
 */

/**
 * @param {string} sessionId
 * @returns {Transcript}
 */
export function emptyTranscript(sessionId) {
  return {
    sessionId,
    cwd: null,
    harness: null,
    lastSeq: 0,
    trimmed: false,
    order: [],
    items: {},
    permissions: {},
    pending: [],
    streaming: [],
  };
}

/**
 * @param {Transcript} transcript
 * @param {ResetData} data
 * @returns {Transcript}
 */
export function applyReset(transcript, data) {
  return { ...emptyTranscript(transcript.sessionId), trimmed: data.trimmed };
}

/**
 * @param {string} sessionId
 * @param {SessionEvent[]} events
 * @param {boolean} trimmed
 * @param {string|null} cwd
 * @param {string|null} [harness]
 * @returns {Transcript}
 */
export function transcriptFromEvents(sessionId, events, trimmed, cwd, harness = null) {
  return applyEvents({ ...emptyTranscript(sessionId), trimmed, cwd, harness }, events);
}

/**
 * Applies a batch of events with one copy of the collections, so the cost is
 * linear in the batch size plus the transcript size, not their product.
 * @param {Transcript} transcript
 * @param {SessionEvent[]} events
 * @returns {Transcript}
 */
export function applyEvents(transcript, events) {
  if (!events.some((event) => event.seq > transcript.lastSeq)) {
    return transcript;
  }
  const draft = {
    ...transcript,
    order: [...transcript.order],
    items: { ...transcript.items },
    permissions: { ...transcript.permissions },
    pending: [...transcript.pending],
    streaming: [...transcript.streaming],
  };
  for (const event of events) {
    if (event.seq > draft.lastSeq) {
      reduceEvent(draft, event);
      draft.lastSeq = event.seq;
    }
  }
  return draft;
}

/**
 * @param {Transcript} draft
 * @param {Item} item
 * @param {string|null} parentToolUseId
 */
function addItem(draft, item, parentToolUseId) {
  draft.items[item.key] = item;
  const parent = parentToolUseId === null ? undefined : draft.items[`t:${parentToolUseId}`];
  if (parent && parent.kind === 'tool') {
    draft.items[parent.key] = {
      ...parent,
      rev: parent.rev + 1,
      children: [...parent.children, item.key],
    };
  } else {
    draft.order.push(item.key);
  }
}

/**
 * @param {Transcript} draft
 * @param {string} key
 * @param {Record<string, unknown>} patch
 */
function patchItem(draft, key, patch) {
  const current = draft.items[key];
  if (current) {
    draft.items[key] = /** @type {Item} */ ({ ...current, ...patch, rev: current.rev + 1 });
  }
}

/**
 * @param {string} toolUseId
 * @param {Partial<ToolItem>} fields
 * @returns {ToolItem}
 */
function newTool(toolUseId, fields) {
  return {
    key: `t:${toolUseId}`,
    rev: 1,
    kind: 'tool',
    uuid: null,
    toolUseId,
    name: 'Tool',
    input: {},
    parentToolUseId: null,
    result: null,
    requestId: null,
    decision: null,
    scope: null,
    progressSeconds: null,
    children: [],
    truncated: false,
    ...fields,
  };
}

/**
 * @param {Transcript} draft
 * @param {string} uuid
 * @param {number} sentAt
 * @returns {string} the key of the command's item
 */
function ensureShell(draft, uuid, sentAt) {
  const key = `s:${uuid}`;
  if (!draft.items[key]) {
    addItem(
      draft,
      { key, rev: 1, kind: 'shell', uuid, command: '', result: null, ts: sentAt },
      null,
    );
  }
  return key;
}

/**
 * @param {Transcript} draft
 * @param {string} blockId
 * @param {string|null} parentToolUseId
 */
function ensureText(draft, blockId, parentToolUseId) {
  const key = `b:${blockId}`;
  if (!draft.items[key]) {
    addItem(
      draft,
      { key, rev: 1, kind: 'text', uuid: null, text: '', streaming: true, parentToolUseId },
      parentToolUseId,
    );
    draft.streaming.push(key);
  }
}

/**
 * @param {Transcript} draft
 * @param {string[]} uuids
 */
function retract(draft, uuids) {
  const doomed = new Set(
    Object.values(draft.items)
      .filter((item) => 'uuid' in item && item.uuid !== null && uuids.includes(item.uuid))
      .map((item) => item.key),
  );
  if (doomed.size === 0) {
    return;
  }
  /** @type {Record<string, Item>} */
  const items = {};
  for (const [key, item] of Object.entries(draft.items)) {
    if (doomed.has(key)) {
      continue;
    }
    items[key] =
      item.kind === 'tool' && item.children.some((child) => doomed.has(child))
        ? {
            ...item,
            rev: item.rev + 1,
            children: item.children.filter((child) => !doomed.has(child)),
          }
        : item;
  }
  draft.items = items;
  draft.order = draft.order.filter((key) => !doomed.has(key));
  draft.streaming = draft.streaming.filter((key) => !doomed.has(key));
}

/**
 * @param {Transcript} draft
 * @param {SessionEvent} event
 */
function reduceEvent(draft, event) {
  switch (event.type) {
    case 'user': {
      const key = `u:${event.uuid}`;
      if (!draft.items[key]) {
        addItem(
          draft,
          {
            key,
            rev: 1,
            kind: 'user',
            uuid: event.uuid,
            text: event.text,
            images: event.images ?? [],
            files: event.files ?? [],
            ts: event.ts,
          },
          null,
        );
      }
      break;
    }
    case 'text_delta': {
      ensureText(draft, event.blockId, event.parentToolUseId);
      const key = `b:${event.blockId}`;
      const current = /** @type {TextItem} */ (draft.items[key]);
      patchItem(draft, key, { text: current.text + event.text });
      break;
    }
    case 'text': {
      ensureText(draft, event.blockId, event.parentToolUseId);
      const key = `b:${event.blockId}`;
      patchItem(draft, key, { text: event.text, uuid: event.uuid, streaming: false });
      draft.streaming = draft.streaming.filter((streamingKey) => streamingKey !== key);
      break;
    }
    case 'thinking': {
      const key = `b:${event.blockId}`;
      if (draft.items[key]) {
        patchItem(draft, key, { text: event.text, uuid: event.uuid });
      } else {
        addItem(
          draft,
          { key, rev: 1, kind: 'thinking', uuid: event.uuid, text: event.text },
          event.parentToolUseId,
        );
      }
      break;
    }
    case 'tool_use': {
      const key = `t:${event.toolUseId}`;
      const fields = {
        uuid: event.uuid,
        name: event.name,
        input: event.input,
        parentToolUseId: event.parentToolUseId,
        truncated: event.truncated === true,
      };
      if (draft.items[key]) {
        patchItem(draft, key, fields);
      } else {
        addItem(draft, newTool(event.toolUseId, fields), event.parentToolUseId);
      }
      break;
    }
    case 'tool_result': {
      const key = `t:${event.toolUseId}`;
      if (!draft.items[key]) {
        addItem(draft, newTool(event.toolUseId, {}), null);
      }
      patchItem(draft, key, {
        result: {
          isError: event.isError,
          text: event.text,
          patch: event.patch,
          truncated: event.truncated === true,
          backgroundTaskId: event.backgroundTaskId,
        },
      });
      break;
    }
    case 'permission_request': {
      const { seq: _seq, ts: _ts, type: _type, truncated, ...request } = event;
      const toolKey = `t:${request.toolUseId ?? request.requestId}`;
      draft.permissions[request.requestId] = {
        request,
        truncated: truncated === true,
        resolution: null,
      };
      if (!draft.pending.includes(request.requestId)) {
        draft.pending.push(request.requestId);
      }
      if (draft.items[toolKey]) {
        patchItem(draft, toolKey, { requestId: request.requestId });
      } else {
        addItem(
          draft,
          newTool(request.toolUseId ?? request.requestId, {
            name: request.toolName,
            input: request.input,
            requestId: request.requestId,
            truncated: truncated === true,
          }),
          null,
        );
      }
      break;
    }
    case 'permission_resolved': {
      const entry = draft.permissions[event.requestId];
      if (entry) {
        draft.permissions[event.requestId] = {
          ...entry,
          resolution: { decision: event.decision, scope: event.scope },
        };
        draft.pending = draft.pending.filter((requestId) => requestId !== event.requestId);
        patchItem(draft, `t:${entry.request.toolUseId ?? event.requestId}`, {
          decision: event.decision,
          scope: event.scope,
        });
      }
      break;
    }
    case 'turn_end': {
      for (const key of draft.streaming) {
        patchItem(draft, key, { streaming: false });
      }
      draft.streaming = [];
      addItem(
        draft,
        {
          key: `e:${event.seq}`,
          rev: 1,
          kind: 'turn',
          ok: event.ok,
          subtype: event.subtype,
          durationMs: event.durationMs,
          costUsd: event.costUsd,
          errors: event.errors,
        },
        null,
      );
      break;
    }
    case 'notice':
      addItem(
        draft,
        { key: `n:${event.seq}`, rev: 1, kind: 'notice', level: event.level, text: event.text },
        null,
      );
      break;
    case 'retract':
      retract(draft, event.uuids);
      break;
    case 'shell':
      patchItem(draft, ensureShell(draft, event.uuid, event.ts), { command: event.command });
      break;
    case 'shell_result': {
      const { seq: _seq, ts: sentAt, type: _type, uuid, ...result } = event;
      patchItem(draft, ensureShell(draft, uuid, sentAt), { result });
      break;
    }
  }
}

/**
 * @param {Transcript} transcript
 * @param {ProgressData} data
 * @returns {Transcript}
 */
export function applyProgress(transcript, data) {
  const key = `t:${data.toolUseId}`;
  const current = transcript.items[key];
  if (current?.kind !== 'tool') {
    return transcript;
  }
  return {
    ...transcript,
    items: {
      ...transcript.items,
      [key]: { ...current, rev: current.rev + 1, progressSeconds: data.elapsedSeconds },
    },
  };
}
