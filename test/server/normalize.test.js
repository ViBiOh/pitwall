import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNormalizer } from '../../src/server/normalize.js';
import { shellContent } from '../../src/server/shell-tags.js';
import { attachment, imageBytes } from '../helpers/images.js';
import {
  assistantText,
  assistantThinking,
  assistantToolUse,
  backgroundTasks,
  init,
  rateLimit,
  result,
  streamText,
  system,
  toolResult,
} from '../helpers/sdk-fixtures.js';

/** @typedef {import('../../src/server/normalize.js').Output} Output */

/** @param {any[]} messages @param {'live' | 'history'} [mode] */
function run(messages, mode = 'live') {
  const normalizer = createNormalizer({ mode });
  return messages.flatMap((message) => normalizer.push(message));
}

/**
 * @param {Output[]} outputs
 * @returns {Record<string, any>[]}
 */
const events = (outputs) => outputs.flatMap((out) => (out.kind === 'event' ? [out.event] : []));

const UNCHECKED_DENIAL = {
  tool_name: 'Bash',
  tool_use_id: 'toolu_1',
  tool_input: { command: 'rm -rf build' },
  auto_mode_unchecked: 'no_verdict',
};

test('deltas and finals match by FIFO across two text blocks of one message', () => {
  const outputs = run([
    ...streamText({ messageId: 'm1', index: 0, chunks: ['Hel', 'lo'] }),
    ...streamText({ messageId: 'm1', index: 1, chunks: ['Bye'] }),
    assistantText({ messageId: 'm1', uuid: 'u1', text: 'Hello' }),
    assistantText({ messageId: 'm1', uuid: 'u2', text: 'Bye' }),
  ]);
  const byType = events(outputs).map((event) => [event.type, event.blockId, event.text]);
  assert.deepEqual(byType, [
    ['text_delta', 'm1:0', 'Hel'],
    ['text_delta', 'm1:0', 'lo'],
    ['text_delta', 'm1:1', 'Bye'],
    ['text', 'm1:0', 'Hello'],
    ['text', 'm1:1', 'Bye'],
  ]);
});

test('without partial messages the blocks still appear', () => {
  const [event] = events(run([assistantText({ messageId: 'm', uuid: 'u', text: 'hi' })]));
  assert.deepEqual(event, {
    type: 'text',
    blockId: 'm:u',
    parentToolUseId: null,
    uuid: 'u',
    text: 'hi',
  });
});

test('empty text blocks are skipped and queues reset on result', () => {
  const outputs = run([
    ...streamText({ messageId: 'm', chunks: [] }),
    result(),
    assistantText({ messageId: 'm', uuid: 'u', text: 'fresh' }),
  ]);
  const texts = events(outputs).filter((event) => event.type === 'text');
  assert.equal(texts[0].blockId, 'm:u');
});

test('subagent stream events are ignored and subagent blocks keep their parent', () => {
  const outputs = run([
    ...streamText({ messageId: 'sub', chunks: ['x'], parent: 'tool-1' }),
    assistantText({ messageId: 'sub', uuid: 'u', text: 'inner', parent: 'tool-1' }),
  ]);
  const list = events(outputs);
  assert.deepEqual(
    list.map((event) => event.type),
    ['text'],
  );
  assert.equal(list[0].parentToolUseId, 'tool-1');
});

test('only main thread assistant messages report the turn as working', () => {
  const working = (/** @type {any[]} */ messages) =>
    run(messages).filter((out) => out.kind === 'working').length;
  const cases = {
    'main thread text': [[assistantText({ messageId: 'm', text: 'x' })], 1],
    'main thread thinking': [[assistantThinking({ messageId: 'm', thinking: 'x' })], 1],
    'main thread tool use': [
      [assistantToolUse({ messageId: 'm', toolUseId: 't', name: 'Bash', input: {} })],
      1,
    ],
    'subagent text': [[assistantText({ messageId: 'm', text: 'x', parent: 'tool-1' })], 0],
    'stream deltas only': [streamText({ messageId: 'm', chunks: ['x'] }), 0],
  };
  for (const [name, [messages, expected]] of Object.entries(cases)) {
    assert.equal(working(/** @type {any[]} */ (messages)), expected, name);
  }
});

test('tool_use and tool_result pair up by id', () => {
  const list = events(
    run([
      assistantToolUse({
        messageId: 'm',
        uuid: 'u',
        toolUseId: 't1',
        name: 'Bash',
        input: { command: 'ls' },
      }),
      toolResult({ toolUseId: 't1', text: 'a.txt', uuid: 'r' }),
    ]),
  );
  assert.deepEqual(list[0], {
    type: 'tool_use',
    toolUseId: 't1',
    parentToolUseId: null,
    uuid: 'u',
    name: 'Bash',
    input: { command: 'ls' },
  });
  assert.deepEqual(list[1], {
    type: 'tool_result',
    toolUseId: 't1',
    uuid: 'r',
    isError: false,
    text: 'a.txt',
    patch: null,
    backgroundTaskId: null,
  });
});

test('tool_result names the task a tool left running in the background', () => {
  const cases = {
    'agent launched in the background': [{ status: 'async_launched', agentId: 'a1' }, 'a1'],
    'remote agent': [{ status: 'remote_launched', taskId: 'r1' }, 'r1'],
    'workflow launched in the background': [{ status: 'async_launched', taskId: 'w1' }, 'w1'],
    'backgrounded bash command': [{ stdout: '', backgroundTaskId: 'b1' }, 'b1'],
    'agent that finished': [{ status: 'completed', agentId: 'a1' }, null],
    'bash command that finished': [{ stdout: 'ok', interrupted: false }, null],
    'id that is not a string': [{ status: 'async_launched', agentId: 1 }, null],
    'no structured result': [undefined, null],
    'string result': ['done', null],
  };
  for (const [name, [structured, expected]] of Object.entries(cases)) {
    const [event] = events(run([toolResult({ toolUseId: 't', text: 'ok', structured })]));
    assert.equal(event.backgroundTaskId, expected, name);
  }
});

test('tool_result text joins text blocks, marks images and flags errors', () => {
  const content = [
    { type: 'text', text: 'one' },
    { type: 'image', source: {} },
    { type: 'text', text: 'two' },
  ];
  const [event] = events(run([toolResult({ toolUseId: 't', content, isError: true })]));
  assert.equal(event.text, 'one\n[image]\ntwo');
  assert.equal(event.isError, true);
});

test('structuredPatch passes through when valid and is rejected when malformed', () => {
  const good = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }];
  const cases = {
    valid: [good, good],
    'missing number': [[{ oldStart: 1, lines: [] }], null],
    'non string line': [[{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [1] }], null],
    'not an array': ['patch', null],
    absent: [undefined, null],
  };
  for (const [name, [patch, expected]] of Object.entries(cases)) {
    const [event] = events(
      run([toolResult({ toolUseId: 't', text: 'ok', structuredPatch: patch })]),
    );
    assert.deepEqual(event.patch, expected, name);
  }
});

test('the patch is dropped when a message carries several tool results', () => {
  const message = toolResult({
    toolUseId: 'a',
    text: 'x',
    structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [] }],
  });
  /** @type {any} */ (message).message.content.push({
    type: 'tool_result',
    tool_use_id: 'b',
    content: 'y',
  });
  const list = events(run([message]));
  assert.equal(list.length, 2);
  assert.ok(list.every((event) => event.patch === null));
});

test('supersedes emits a retract before the blocks', () => {
  const list = events(
    run([
      assistantText({ messageId: 'm', uuid: 'new', text: 'v2', extra: { supersedes: ['old'] } }),
    ]),
  );
  assert.deepEqual(
    list.map((event) => event.type),
    ['retract', 'text'],
  );
  assert.deepEqual(list[0].uuids, ['old']);
});

test('thinking appears only when non-empty', () => {
  const list = events(
    run([
      assistantThinking({ messageId: 'm', uuid: 'a', thinking: '' }),
      assistantThinking({ messageId: 'm', uuid: 'b', thinking: 'hmm' }),
    ]),
  );
  assert.deepEqual(
    list.map((event) => [event.type, event.text]),
    [['thinking', 'hmm']],
  );
});

test('result maps to a turn output followed by turn_end', () => {
  const outputs = run([result({ costUsd: 0.5, queued: 2 })]);
  assert.deepEqual(outputs[0], { kind: 'turn', ok: true, queuedTurnCount: 2, costUsd: 0.5 });
  assert.deepEqual(/** @type {any} */ (outputs[1]).event, {
    type: 'turn_end',
    ok: true,
    subtype: 'success',
    durationMs: 1200,
    costUsd: 0.5,
    numTurns: 1,
    errors: [],
  });
});

test('failed results are not ok and keep their errors', () => {
  const cases = {
    'error subtype': [result({ subtype: 'error_during_execution', errors: ['boom'] }), ['boom']],
    'is_error flag': [result({ isError: true }), []],
    'is_error flag with a result text': [
      result({ isError: true, text: 'Credit balance is too low' }),
      ['Credit balance is too low'],
    ],
    'an API error after a call auto mode could not check': [
      result({
        isError: true,
        text: 'API Error: 529 overloaded',
        terminalReason: 'api_error',
        denials: [UNCHECKED_DENIAL],
      }),
      ['API Error: 529 overloaded'],
    ],
  };
  for (const [name, [message, errors]] of Object.entries(cases)) {
    const outputs = run([message]);
    const [event] = events(outputs);
    assert.equal(event.ok, false, name);
    assert.equal(/** @type {any} */ (outputs[0]).ok, false, name);
    assert.deepEqual(event.errors, errors, name);
  }
  assert.equal(/** @type {any} */ (run([result()])[0]).queuedTurnCount, null);
});

test('a turn that answered after auto mode refused a call it could not check is ok', () => {
  const outputs = run([
    result({
      isError: true,
      text: 'Here is the summary you asked for.',
      terminalReason: 'completed',
      denials: [UNCHECKED_DENIAL],
    }),
  ]);
  const [event] = events(outputs);
  assert.deepEqual([/** @type {any} */ (outputs[0]).ok, event.ok, event.errors], [true, true, []]);
});

test('assistant error codes map to notices', () => {
  const cases = {
    authentication_failed:
      /Authentication failed\. Check that Claude Code is signed in \(run `claude -p hi`\)\./,
    rate_limit: /^Rate limited\.$/,
    overloaded: /^API overloaded\.$/,
    max_output_tokens: /output token limit/,
    server_error: /^API error: server_error$/,
  };
  for (const [code, pattern] of Object.entries(cases)) {
    const [event] = events(
      run([assistantText({ messageId: 'm', uuid: code, text: '', extra: { error: code } })]),
    );
    assert.equal(event.level, 'error', code);
    assert.match(event.text, pattern, code);
  }
});

test('system messages become notices, meta and state', () => {
  const cases = {
    compact: [system({ subtype: 'compact_boundary' }), 'Conversation compacted'],
    compacting: [system({ subtype: 'status', status: 'compacting' }), 'Compacting conversation…'],
    retry: [
      system({
        subtype: 'api_retry',
        error_status: 529,
        retry_delay_ms: 2000,
        attempt: 1,
        max_retries: 5,
      }),
      'API error 529; retrying in 2s (1/5)',
    ],
    'low notification': [system({ subtype: 'notification', priority: 'low', text: 'fyi' }), 'fyi'],
  };
  for (const [name, [message, text]] of Object.entries(cases)) {
    assert.equal(events(run([message]))[0].text, text, name);
  }
  assert.equal(
    events(run([system({ subtype: 'notification', priority: 'high', text: 'x' })]))[0].level,
    'warn',
  );
  assert.equal(
    events(run([system({ subtype: 'notification', priority: 'low', text: 'x' })]))[0].level,
    'info',
  );
  assert.deepEqual(run([system({ subtype: 'session_state_changed', state: 'idle' })]), [
    { kind: 'state', state: 'idle' },
  ]);
  assert.deepEqual(run([system({ subtype: 'status', status: null, permissionMode: 'plan' })]), [
    { kind: 'meta', permissionMode: 'plan' },
  ]);
});

test('newer system subtypes become notices', () => {
  const cases = {
    'warning info': [
      system({ subtype: 'informational', level: 'warning', content: 'careful' }),
      'warn',
      'careful',
    ],
    'info level is silent': [
      system({ subtype: 'informational', level: 'info', content: 'fyi' }),
      null,
      null,
    ],
    fallback: [
      system({ subtype: 'model_refusal_fallback', original_model: 'a', fallback_model: 'b' }),
      'warn',
      'a refused the request; retrying on b',
    ],
    'no fallback': [
      system({ subtype: 'model_refusal_no_fallback', content: 'refused' }),
      'error',
      'refused',
    ],
    denied: [
      system({ subtype: 'permission_denied', tool_name: 'Bash', message: 'nope' }),
      'warn',
      'Permission denied for Bash: nope',
    ],
    'writes lost': [
      system({
        subtype: 'session_writes_lost',
        lost: ['transcript', 'metadata'],
        error_code: 'EIO',
      }),
      'error',
      'Claude Code could not save transcript and metadata (EIO)',
    ],
    mirror: [
      system({ subtype: 'mirror_error', error: 'disk' }),
      'warn',
      'Transcript mirror error: disk',
    ],
  };
  for (const [name, [message, level, text]] of Object.entries(cases)) {
    const found = events(run([message]));
    if (level === null) {
      assert.deepEqual(found, [], name);
    } else {
      assert.deepEqual([found[0].level, found[0].text], [level, text], name);
    }
  }
});

test('an unknown system subtype is reported to onIgnored and produces nothing', () => {
  /** @type {string[]} */
  const ignored = [];
  const normalizer = createNormalizer({ mode: 'live', onIgnored: (what) => ignored.push(what) });
  assert.deepEqual(normalizer.push(/** @type {any} */ (system({ subtype: 'brand_new' }))), []);
  assert.deepEqual(ignored, ['system/brand_new']);
});

test('local command output becomes a text event', () => {
  const [event] = events(
    run([system({ subtype: 'local_command_output', uuid: 'c', content: 'out' })]),
  );
  assert.equal(event.type, 'text');
  assert.equal(event.blockId, 'c');
  assert.equal(event.text, 'out');
});

test('init emits meta and no notice, even for MCP servers that failed or need a sign in', () => {
  const message = init({
    mcpServers: [
      { name: 'good', status: 'connected' },
      { name: 'bad', status: 'failed' },
      { name: 'auth', status: 'needs-auth' },
    ],
  });
  const output = createNormalizer({ mode: 'live' }).push(message);
  assert.deepEqual(
    output.map((entry) => entry.kind),
    ['meta'],
  );
});

test('auth_status and tool_progress', () => {
  assert.equal(events(run([{ type: 'auth_status', error: 'nope', output: [] }]))[0].level, 'error');
  assert.equal(events(run([{ type: 'auth_status', output: ['a', 'b'] }]))[0].text, 'a\nb');
  assert.deepEqual(events(run([{ type: 'auth_status', output: [] }])), []);
  assert.deepEqual(run([{ type: 'tool_progress', tool_use_id: 't', elapsed_time_seconds: 3 }]), [
    { kind: 'progress', data: { toolUseId: 't', elapsedSeconds: 3 } },
  ]);
});

test('history mode emits user events, live mode does not', () => {
  const message = { type: 'user', uuid: 'u', message: { role: 'user', content: 'hello' } };
  assert.deepEqual(events(run([message], 'live')), []);
  assert.deepEqual(events(run([message], 'history')), [{ type: 'user', uuid: 'u', text: 'hello' }]);
  assert.deepEqual(events(run([{ ...message, origin: { kind: 'human' } }], 'history')), [
    { type: 'user', uuid: 'u', text: 'hello' },
  ]);
  const hidden = {
    'a synthetic message': { isSynthetic: true },
    'a meta message, such as the summary a compaction leaves': { is_meta: true },
    'a message from another agent': { origin: { kind: 'peer', from: 'a7d3' } },
  };
  for (const [name, fields] of Object.entries(hidden)) {
    assert.deepEqual(events(run([{ ...message, ...fields }], 'history')), [], name);
  }
});

/**
 * @param {string} uuid
 * @param {unknown} content
 */
const userMessage = (uuid, content) => ({ type: 'user', uuid, message: { role: 'user', content } });

/** @param {Record<string, unknown>} fields */
const historyResult = (fields) => ({
  type: 'shell_result',
  exitCode: null,
  signal: null,
  timedOut: false,
  cancelled: false,
  truncated: false,
  durationMs: 0,
  ...fields,
});

test('history mode reads ! commands back, in the shape of pitwall and of Claude Code', () => {
  const cases = {
    'pitwall: one message of two blocks, tags in the text read back': {
      messages: [
        userMessage(
          'p',
          shellContent("echo '</bash-input>' && echo <x>", {
            stdout: 'a & b </bash-stdout>\n',
            stderr: '<err> &amp;',
          }),
        ),
      ],
      expected: [
        { type: 'shell', uuid: 'p', command: "echo '</bash-input>' && echo <x>" },
        historyResult({ uuid: 'p', stdout: 'a & b </bash-stdout>\n', stderr: '<err> &amp;' }),
      ],
    },
    'Claude Code: the command, then its output as a message of its own': {
      messages: [
        userMessage('in', '<bash-input>git status</bash-input>'),
        userMessage('out', [
          { type: 'text', text: '<bash-stdout>clean</bash-stdout><bash-stderr></bash-stderr>' },
        ]),
      ],
      expected: [
        { type: 'shell', uuid: 'in', command: 'git status' },
        historyResult({ uuid: 'in', stdout: 'clean', stderr: '' }),
      ],
    },
    'Claude Code: stderr only': {
      messages: [
        userMessage('in', '<bash-input>false</bash-input>'),
        userMessage('out', '<bash-stderr>boom</bash-stderr>'),
      ],
      expected: [
        { type: 'shell', uuid: 'in', command: 'false' },
        historyResult({ uuid: 'in', stdout: '', stderr: 'boom' }),
      ],
    },
    'an output with no command before it keeps its own uuid': {
      messages: [userMessage('out', '<bash-stdout>x</bash-stdout><bash-stderr></bash-stderr>')],
      expected: [historyResult({ uuid: 'out', stdout: 'x', stderr: '' })],
    },
    'a command whose output never came': {
      messages: [userMessage('in', '<bash-input>sleep 9</bash-input>'), userMessage('u', 'next')],
      expected: [
        { type: 'shell', uuid: 'in', command: 'sleep 9' },
        { type: 'user', uuid: 'u', text: 'next' },
      ],
    },
    'tags among other text stay a message': {
      messages: [userMessage('u', 'see <bash-input>ls</bash-input> and more')],
      expected: [{ type: 'user', uuid: 'u', text: 'see <bash-input>ls</bash-input> and more' }],
    },
    'a command followed by other text stays a message': {
      messages: [userMessage('u', '<bash-input>ls</bash-input> please explain')],
      expected: [{ type: 'user', uuid: 'u', text: '<bash-input>ls</bash-input> please explain' }],
    },
  };
  for (const [name, { messages, expected }] of Object.entries(cases)) {
    assert.deepEqual(events(run(messages, 'history')), expected, name);
  }
});

test('Claude gets the output of a ! command as printed', () => {
  assert.deepEqual(shellContent('ls', { stdout: 'a && b <c>', stderr: '&amp;' }), [
    { type: 'text', text: '<bash-input>ls</bash-input>' },
    { type: 'text', text: '<bash-stdout>a && b <c></bash-stdout><bash-stderr>&amp;</bash-stderr>' },
  ]);
});

test('live mode never shows the echo of a ! command', () => {
  const message = userMessage('p', shellContent('ls', { stdout: 'a', stderr: '' }));
  assert.deepEqual(events(run([message], 'live')), []);
});

test('history mode derives block ids from the message uuid', () => {
  const [event] = events(
    run([assistantText({ messageId: 'm', uuid: 'u', text: 'old' })], 'history'),
  );
  assert.equal(event.blockId, 'u:0');
});

test('a rate limit event asks for the plan limits again, whatever its status', () => {
  assert.deepEqual(run([rateLimit('allowed'), rateLimit('rejected')]), [
    { kind: 'rate_limit' },
    { kind: 'rate_limit' },
  ]);
});

test('unknown messages are ignored', () => {
  assert.deepEqual(run([{ type: 'mystery' }, system({ subtype: 'whatever' })]), []);
});

/** @param {import('../../src/protocol.js').ImageAttachment} image */
const imageBlock = ({ mediaType, data }) => ({
  type: 'image',
  source: { type: 'base64', media_type: mediaType, data },
});

test('history user messages keep only the metadata of their images', () => {
  const png = attachment('image/png');
  const cases = {
    'images and text': {
      content: [imageBlock(png), { type: 'text', text: 'look' }],
      expected: { text: 'look', images: [{ mediaType: 'image/png', bytes: imageBytes().length }] },
    },
    'images only': {
      content: [imageBlock(png)],
      expected: { text: '', images: [{ mediaType: 'image/png', bytes: imageBytes().length }] },
    },
    'text only': { content: [{ type: 'text', text: 'plain' }], expected: { text: 'plain' } },
    'url source': {
      content: [
        { type: 'image', source: { type: 'url', url: 'https://x/y.png' } },
        { type: 'text', text: 't' },
      ],
      expected: { text: 't' },
    },
    'unknown media type': {
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: 'AAAA' } },
        { type: 'text', text: 't' },
      ],
      expected: { text: 't' },
    },
  };
  for (const [name, { content, expected }] of Object.entries(cases)) {
    const message = { type: 'user', uuid: 'u', message: { role: 'user', content } };
    const emitted = events(run([message], 'history'));
    assert.deepEqual(emitted, [{ type: 'user', uuid: 'u', ...expected }], name);
    assert.equal(JSON.stringify(emitted).includes(png.data), false, name);
  }
});

test('history user messages show attached files as metadata, apart from the typed text', () => {
  const fileBlock = (/** @type {string} */ name, /** @type {string} */ text) => ({
    type: 'text',
    text: `<attached-file name="${name}">\n${text}\n</attached-file>`,
  });
  const cases = {
    'text and a file': {
      content: [{ type: 'text', text: 'check this' }, fileBlock('a.json', '{"secret": 1}')],
      expected: { text: 'check this', files: [{ name: 'a.json', bytes: 13 }] },
    },
    'files only': {
      content: [fileBlock('a.yaml', 'a: 1'), fileBlock('b.yml', '')],
      expected: {
        text: '',
        files: [
          { name: 'a.yaml', bytes: 4 },
          { name: 'b.yml', bytes: 0 },
        ],
      },
    },
    'an image, text and a file': {
      content: [imageBlock(attachment()), { type: 'text', text: 'x' }, fileBlock('c.json', '[]')],
      expected: {
        text: 'x',
        images: [{ mediaType: 'image/png', bytes: imageBytes().length }],
        files: [{ name: 'c.json', bytes: 2 }],
      },
    },
    'a file next to what looks like a command': {
      content: [{ type: 'text', text: '<bash-input>ls</bash-input>' }, fileBlock('d.json', '1')],
      expected: { text: '<bash-input>ls</bash-input>', files: [{ name: 'd.json', bytes: 1 }] },
    },
  };
  for (const [name, { content, expected }] of Object.entries(cases)) {
    const message = { type: 'user', uuid: 'u', message: { role: 'user', content } };
    const emitted = events(run([message], 'history'));
    assert.deepEqual(emitted, [{ type: 'user', uuid: 'u', ...expected }], name);
    assert.equal(JSON.stringify(emitted).includes('secret'), false, name);
  }
});

test('the background task level becomes a tasks output, once per change', () => {
  const normalizer = createNormalizer({ mode: 'live', now: () => 7 });
  const [first] = normalizer.push(backgroundTasks([{ id: 'a', description: 'npm run dev' }]));
  assert.deepEqual(first, {
    kind: 'tasks',
    tasks: [
      {
        taskId: 'a',
        kind: 'shell',
        description: 'npm run dev',
        status: 'running',
        startedAt: 7,
        lastProgress: null,
      },
    ],
  });
  assert.deepEqual(normalizer.push(backgroundTasks([{ id: 'a', description: 'npm run dev' }])), []);
  assert.deepEqual(normalizer.push(backgroundTasks([])), [{ kind: 'tasks', tasks: [] }]);
});

test('task notifications become notices unless they are ambient or skipped', () => {
  const cases = {
    completed: [
      { status: 'completed', summary: 'tests passed' },
      ['info', 'Background task completed: tests passed'],
    ],
    failed: [{ status: 'failed', summary: 'exit 1' }, ['warn', 'Background task failed: exit 1']],
    stopped: [
      { status: 'stopped', summary: 'killed' },
      ['warn', 'Background task stopped: killed'],
    ],
    ambient: [{ status: 'completed', summary: 'x', ambient: true }, null],
    'skipped transcript': [{ status: 'completed', summary: 'x', skip_transcript: true }, null],
  };
  for (const [name, [fields, expected]] of Object.entries(cases)) {
    const outputs = run([system({ subtype: 'task_notification', task_id: 't', ...fields })]);
    assert.deepEqual(
      events(outputs).map((event) => [event.level, event.text]),
      expected ? [expected] : [],
      name,
    );
  }
});

test('task starts and hook events are quiet and not reported as ignored', () => {
  /** @type {string[]} */
  const ignored = [];
  const normalizer = createNormalizer({ mode: 'live', onIgnored: (what) => ignored.push(what) });
  for (const subtype of ['task_started', 'hook_started', 'hook_progress', 'hook_response']) {
    assert.deepEqual(normalizer.push(system({ subtype, task_id: 't' })), [], subtype);
  }
  assert.deepEqual(ignored, []);
});
