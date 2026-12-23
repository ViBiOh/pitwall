import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPiNormalizer, entryUuid, piHistoryOutputs } from '../../src/server/pi-normalize.js';
import { shellContent } from '../../src/server/shell-tags.js';

const UUID_RE = /^[0-9a-f-]{36}$/;

function setup() {
  let clock = 1_000;
  /** @type {string[]} */
  const ignored = [];
  const normalizer = createPiNormalizer({
    now: () => (clock += 500),
    onIgnored: (what) => ignored.push(what),
  });
  return { normalizer, ignored };
}

/**
 * Replaces the random uuids of message events with a marker, so outputs compare as data.
 * @param {any[]} outputs
 */
function stable(outputs) {
  return outputs.map((output) => {
    if (output.kind !== 'event' || typeof output.event.uuid !== 'string') {
      return output;
    }
    assert.match(output.event.uuid, UUID_RE);
    return { ...output, event: { ...output.event, uuid: 'uuid' } };
  });
}

/**
 * @param {Record<string, unknown>} fields
 * @param {Record<string, unknown>[]} content
 */
const assistant = (content, fields = {}) => ({
  role: 'assistant',
  content,
  stopReason: 'stop',
  usage: { cost: { total: 0.25 } },
  ...fields,
});

test('a text delta without a whole block index is ignored', () => {
  const cases = {
    'a fraction': 1.5,
    'a text': '1',
    missing: undefined,
    'not a number': Number.NaN,
  };
  for (const [name, contentIndex] of Object.entries(cases)) {
    const { normalizer } = setup();
    normalizer.push({ type: 'message_start', message: assistant([]) });
    const outputs = normalizer.push({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex, delta: 'Hel' },
    });
    assert.deepEqual(outputs, [], name);
  }
});

test('a run streams text, then ends its turn with the cost and settles idle', () => {
  const { normalizer } = setup();
  const push = (/** @type {Record<string, unknown>} */ record) => stable(normalizer.push(record));
  assert.deepEqual(push({ type: 'agent_start' }), [{ kind: 'state', state: 'running' }]);
  assert.deepEqual(push({ type: 'message_start', message: { role: 'user', content: 'hi' } }), []);
  assert.deepEqual(push({ type: 'message_end', message: { role: 'user', content: 'hi' } }), []);
  assert.deepEqual(push({ type: 'message_start', message: assistant([]) }), []);
  assert.deepEqual(
    push({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'Hel' },
    }),
    [
      {
        kind: 'event',
        event: { type: 'text_delta', blockId: 'pi1:1', parentToolUseId: null, text: 'Hel' },
      },
    ],
  );
  assert.deepEqual(
    push({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'hmm' },
    }),
    [],
  );
  const base = { blockId: '', parentToolUseId: null, uuid: 'uuid' };
  assert.deepEqual(
    push({
      type: 'message_end',
      message: assistant([
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'Hello' },
        { type: 'toolCall', id: 'call_1', name: 'bash', arguments: { command: 'ls' } },
        { type: 'text', text: '' },
      ]),
    }),
    [
      { kind: 'event', event: { type: 'thinking', ...base, blockId: 'pi1:0', text: 'hmm' } },
      { kind: 'event', event: { type: 'text', ...base, blockId: 'pi1:1', text: 'Hello' } },
      {
        kind: 'event',
        event: {
          type: 'tool_use',
          toolUseId: 'call_1',
          parentToolUseId: null,
          uuid: 'uuid',
          name: 'Bash',
          input: { command: 'ls', timeout: undefined },
        },
      },
    ],
  );
  assert.deepEqual(
    push({
      type: 'message_end',
      message: {
        role: 'toolResult',
        toolCallId: 'call_1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'a\nb' }],
        isError: false,
      },
    }),
    [
      {
        kind: 'event',
        event: {
          type: 'tool_result',
          toolUseId: 'call_1',
          uuid: 'uuid',
          isError: false,
          text: 'a\nb',
          patch: null,
          backgroundTaskId: null,
        },
      },
    ],
  );
  assert.deepEqual(push({ type: 'turn_end' }), []);
  assert.deepEqual(push({ type: 'queue_update', steering: [], followUp: ['later'] }), []);
  assert.deepEqual(push({ type: 'agent_end', willRetry: true }), []);
  assert.deepEqual(push({ type: 'agent_end', willRetry: false }), [
    { kind: 'turn', ok: true, queuedTurnCount: 1, costUsd: 0.25 },
    {
      kind: 'event',
      event: {
        type: 'turn_end',
        ok: true,
        subtype: 'success',
        durationMs: 500,
        costUsd: 0.25,
        numTurns: 1,
        errors: [],
      },
    },
  ]);
  assert.deepEqual(push({ type: 'agent_settled', aborted: false }), [
    { kind: 'state', state: 'idle' },
  ]);
});

test('a failed or aborted run ends its turn not ok, with the error', () => {
  /** @type {Record<string, {message: Record<string, unknown>, notices: string[], subtype: string, errors: string[]}>} */
  const cases = {
    'a provider error': {
      message: assistant([], { stopReason: 'error', errorMessage: '529 overloaded' }),
      notices: ['529 overloaded'],
      subtype: 'error',
      errors: ['529 overloaded'],
    },
    'an abort': {
      message: assistant([{ type: 'text', text: 'partial' }], { stopReason: 'aborted' }),
      notices: [],
      subtype: 'aborted',
      errors: [],
    },
  };
  for (const [name, { message, notices, subtype, errors }] of Object.entries(cases)) {
    const { normalizer } = setup();
    normalizer.startCost(1);
    normalizer.push({ type: 'agent_start' });
    normalizer.push({ type: 'message_start', message });
    const outputs = /** @type {any[]} */ (normalizer.push({ type: 'message_end', message }));
    assert.deepEqual(
      outputs
        .filter((output) => output.event?.type === 'notice')
        .map((output) => output.event.text),
      notices,
      name,
    );
    const [turn, end] = /** @type {any[]} */ (normalizer.push({ type: 'agent_end' }));
    assert.deepEqual(
      [turn.ok, turn.costUsd, end.event.ok, end.event.subtype, end.event.errors],
      [false, 1.25, false, subtype, errors],
      name,
    );
  }
});

test('pi built in tools show as the cards of their kind, others as they come', () => {
  /** @type {Record<string, {call: Record<string, unknown>, name: string, input: Record<string, unknown>}>} */
  const cases = {
    read: {
      call: { name: 'read', arguments: { path: 'a.txt', offset: 3 } },
      name: 'Read',
      input: { file_path: 'a.txt', offset: 3, limit: undefined },
    },
    write: {
      call: { name: 'write', arguments: { path: 'a.txt', content: 'x' } },
      name: 'Write',
      input: { file_path: 'a.txt', content: 'x' },
    },
    edit: {
      call: {
        name: 'edit',
        arguments: { path: 'a.txt', edits: [{ oldText: 'a', newText: 'b' }, 5] },
      },
      name: 'MultiEdit',
      input: { file_path: 'a.txt', edits: [{ old_string: 'a', new_string: 'b' }] },
    },
    'an edit without edits': {
      call: { name: 'edit', arguments: { path: 'a.txt' } },
      name: 'MultiEdit',
      input: { file_path: 'a.txt', edits: [] },
    },
    grep: {
      call: { name: 'grep', arguments: { pattern: 'x', glob: '*.js', ignoreCase: true } },
      name: 'Grep',
      input: { pattern: 'x', glob: '*.js', ignoreCase: true },
    },
    find: {
      call: { name: 'find', arguments: { pattern: '*.js', path: 'src' } },
      name: 'Glob',
      input: { pattern: '*.js', path: 'src' },
    },
    ls: { call: { name: 'ls', arguments: { path: 'src' } }, name: 'LS', input: { path: 'src' } },
    'a subagent': {
      call: {
        name: 'subagent',
        arguments: { agent: 'scout', task: 'look', label: 'Survey', model: 'm' },
      },
      name: 'Agent',
      input: {
        model: 'm',
        description: 'Survey',
        subagent_type: 'scout',
        prompt: 'look',
        run_in_background: true,
      },
    },
    'a subagent in the foreground': {
      call: { name: 'subagent', arguments: { agent: 'scout', task: 'look', async: false } },
      name: 'Agent',
      input: {
        description: undefined,
        subagent_type: 'scout',
        prompt: 'look',
        run_in_background: undefined,
      },
    },
    'parallel subagents': {
      call: {
        name: 'subagent',
        arguments: {
          tasks: [
            { agent: 'scout', task: 'look' },
            { agent: 'scout', task: 'again' },
            { agent: 'worker', task: 'fix' },
            'junk',
          ],
        },
      },
      name: 'Agent',
      input: {
        description: undefined,
        subagent_type: 'scout, worker',
        prompt: '**scout**\n\nlook\n\n**scout**\n\nagain\n\n**worker**\n\nfix',
        run_in_background: true,
      },
    },
    'a question': {
      call: { name: 'ask_user_question', arguments: { questions: [{ question: 'Which?' }] } },
      name: 'AskUserQuestion',
      input: { questions: [{ question: 'Which?' }] },
    },
    'a subagent call without a task': {
      call: { name: 'subagent', arguments: { action: 'list' } },
      name: 'subagent',
      input: { action: 'list' },
    },
    'an MCP tool': {
      call: { name: 'mcp__docs__search', arguments: { query: 'x' } },
      name: 'mcp__docs__search',
      input: { query: 'x' },
    },
    'a tool without arguments': { call: { name: 'todo' }, name: 'todo', input: {} },
  };
  for (const [name, { call, name: card, input }] of Object.entries(cases)) {
    const { normalizer } = setup();
    const message = assistant([{ type: 'toolCall', id: 'call_1', ...call }]);
    normalizer.push({ type: 'message_start', message });
    const [output] = /** @type {any[]} */ (normalizer.push({ type: 'message_end', message }));
    assert.deepEqual([output.event.name, output.event.input], [card, input], name);
  }
});

test('the patch of an edit result becomes the hunks of its diff', () => {
  const patch = [
    '--- /work/a.txt',
    '+++ /work/a.txt',
    '@@ -1,3 +1,3 @@',
    ' keep',
    '-old',
    '+new',
    ' --- dashes',
    '@@ -9 +9,2 @@',
    ' last',
    '+added',
    '\\ No newline at end of file',
    '',
  ].join('\n');
  /** @type {Record<string, {toolName: string, details: unknown, patch: unknown}>} */
  const cases = {
    'an edit': {
      toolName: 'edit',
      details: { diff: 'shown', patch, firstChangedLine: 2 },
      patch: [
        {
          oldStart: 1,
          oldLines: 3,
          newStart: 1,
          newLines: 3,
          lines: [' keep', '-old', '+new', ' --- dashes'],
        },
        { oldStart: 9, oldLines: 1, newStart: 9, newLines: 2, lines: [' last', '+added'] },
      ],
    },
    'an edit without hunks': {
      toolName: 'edit',
      details: { patch: '--- a\n+++ a\n' },
      patch: null,
    },
    'an edit without details': { toolName: 'edit', details: undefined, patch: null },
    'another tool with a patch': { toolName: 'custom', details: { patch }, patch: null },
  };
  for (const [name, { toolName, details, patch: hunks }] of Object.entries(cases)) {
    const { normalizer } = setup();
    const message = { role: 'toolResult', toolCallId: 'call_1', toolName, content: [], details };
    const [output] = /** @type {any[]} */ (normalizer.push({ type: 'message_end', message }));
    assert.deepEqual(output.event.patch, hunks, name);
  }
});

test('notices, levels and ignored records', () => {
  /** @type {Record<string, {record: Record<string, unknown>, outputs: unknown[], ignored?: string[]}>} */
  const cases = {
    'a retry': {
      record: { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, errorMessage: '529' },
      outputs: [
        {
          kind: 'event',
          event: { type: 'notice', level: 'warn', text: 'Retrying (attempt 1 of 3): 529' },
        },
      ],
    },
    'retries that worked': { record: { type: 'auto_retry_end', success: true }, outputs: [] },
    'retries that failed': {
      record: { type: 'auto_retry_end', success: false, finalError: 'gave up' },
      outputs: [{ kind: 'event', event: { type: 'notice', level: 'error', text: 'gave up' } }],
    },
    'a compaction start': {
      record: { type: 'compaction_start', reason: 'threshold' },
      outputs: [
        {
          kind: 'event',
          event: { type: 'notice', level: 'info', text: 'Compacting the conversation' },
        },
      ],
    },
    'a compaction': {
      record: { type: 'compaction_end', result: {}, aborted: false },
      outputs: [
        { kind: 'event', event: { type: 'notice', level: 'info', text: 'Conversation compacted' } },
      ],
    },
    'an aborted compaction': { record: { type: 'compaction_end', aborted: true }, outputs: [] },
    'a failed compaction': {
      record: { type: 'compaction_end', aborted: false, errorMessage: 'too long' },
      outputs: [
        {
          kind: 'event',
          event: { type: 'notice', level: 'warn', text: 'Compaction failed: too long' },
        },
      ],
    },
    'an extension error': {
      record: { type: 'extension_error', error: 'boom' },
      outputs: [
        {
          kind: 'event',
          event: { type: 'notice', level: 'warn', text: 'A pi extension failed: boom' },
        },
      ],
    },
    'a thinking level': {
      record: { type: 'thinking_level_changed', level: 'high' },
      outputs: [{ kind: 'meta', effort: 'high' }],
    },
    'an unknown record': {
      record: { type: 'entry_appended' },
      outputs: [],
      ignored: ['entry_appended'],
    },
    'a record without a type': { record: {}, outputs: [], ignored: ['a record without a type'] },
  };
  for (const [name, { record, outputs, ignored = [] }] of Object.entries(cases)) {
    const { normalizer, ignored: seen } = setup();
    assert.deepEqual(normalizer.push(record), outputs, name);
    assert.deepEqual(seen, ignored, name);
  }
});

test('the history of a restored session shows what was sent, said and run', () => {
  const shell = shellContent('ls', { stdout: 'a\n', stderr: '' });
  const messages = [
    { role: 'system', content: 'You are pi' },
    { role: 'user', content: 'fix it' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
        { type: 'image', data: 'AAAA', mimeType: 'image/bmp' },
      ],
    },
    { role: 'user', content: shell.map((block) => block.text).join('\n\n') },
    { role: 'user', content: [] },
    assistant([{ type: 'text', text: 'done' }]),
    { role: 'toolResult', toolCallId: 'call_1', content: 'ok', isError: true },
    { role: 'bashExecution', command: 'ls' },
    'not a message',
  ];
  const raw = piHistoryOutputs(messages.map((message, i) => ({ entryId: `0000000${i}`, message })));
  const outputs = stable(raw);
  assert.deepEqual(
    outputs.map((/** @type {any} */ output) => output.event.type),
    ['user', 'user', 'shell', 'shell_result', 'text', 'tool_result'],
  );
  assert.deepEqual(outputs[0].event, { type: 'user', uuid: 'uuid', text: 'fix it' });
  assert.deepEqual(
    raw.slice(0, 2).map((/** @type {any} */ output) => output.event.uuid),
    [entryUuid('00000001'), entryUuid('00000002')],
  );
  assert.deepEqual(outputs[1].event.images, [{ mediaType: 'image/png', bytes: 8 }]);
  assert.deepEqual(
    [outputs[2].event.command, outputs[3].event.stdout, outputs[3].event.uuid],
    ['ls', 'a\n', outputs[2].event.uuid],
  );
  assert.deepEqual([outputs[4].event.blockId, outputs[4].event.text], ['pi1:0', 'done']);
  assert.deepEqual([outputs[5].event.text, outputs[5].event.isError], ['ok', true]);
});
