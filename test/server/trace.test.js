import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TRACE_MAX_ENTRIES, TRACE_TEXT_MAX_CHARS } from '../../src/server/constants.js';
import { createScrubber } from '../../src/server/scrub.js';
import { createTrace } from '../../src/server/trace.js';

const lineOf = (/** @type {Record<string, any>} */ message) => {
  const trace = createTrace({ now: () => 0, scrub: createScrubber([]) });
  trace.addMessage(message);
  return trace.all().map(({ kind, title, detail }) => [kind, title, detail]);
};

test('a system message without a usable subtype is traced as unknown instead of throwing', () => {
  const cases = {
    'no subtype': { type: 'system' },
    'a number': { type: 'system', subtype: 5 },
    null: { type: 'system', subtype: null },
    'an object': { type: 'system', subtype: {} },
  };
  for (const [name, message] of Object.entries(cases)) {
    assert.deepEqual(lineOf(message), [['sdk', 'system/unknown', null]], name);
  }
});

test('high volume message types are not traced', () => {
  assert.deepEqual(lineOf({ type: 'stream_event', event: {} }), []);
  assert.deepEqual(lineOf({ type: 'tool_progress' }), []);
});

test('system messages are summarized without content', () => {
  const cases = {
    init: [
      { subtype: 'init', model: 'opus', permissionMode: 'auto', tools: ['a', 'b'] },
      [['sdk', 'system/init', 'model opus, mode auto, 2 tools']],
    ],
    'init without tools': [
      { subtype: 'init', model: 'opus', permissionMode: 'auto' },
      [['sdk', 'system/init', 'model opus, mode auto, 0 tools']],
    ],
    'hook started': [
      { subtype: 'hook_started', hook_event: 'PreToolUse', hook_name: 'PreToolUse:Bash' },
      [['hook', 'PreToolUse PreToolUse:Bash', 'started']],
    ],
    'hook progress': [
      { subtype: 'hook_progress', hook_event: 'PreToolUse', hook_name: 'PreToolUse:Bash' },
      [['hook', 'PreToolUse PreToolUse:Bash', 'running']],
    ],
    'permission hook success': [
      {
        subtype: 'hook_response',
        hook_event: 'PreToolUse',
        hook_name: 'PreToolUse:Bash',
        outcome: 'success',
        exit_code: 0,
      },
      [['hook', 'PreToolUse PreToolUse:Bash', 'success exit 0']],
    ],
    'permission hook error never carries its output': [
      {
        subtype: 'hook_response',
        hook_event: 'PermissionDenied',
        hook_name: 'PermissionDenied:Bash',
        outcome: 'error',
        exit_code: 2,
        stderr: 'jq: cannot parse {"command":"cat ~/.ssh/id_rsa"}',
        stdout: 'private output',
        output: 'private output',
      },
      [['hook', 'PermissionDenied PermissionDenied:Bash', 'error exit 2']],
    ],
    'permission denied': [
      {
        subtype: 'permission_denied',
        tool_name: 'Bash',
        decision_reason_type: 'classifier',
        decision_reason: 'rm -rf ~/secrets looks unsafe',
        message: 'rm -rf ~/secrets was denied',
      },
      [['tool', 'Bash', 'denied by classifier']],
    ],
    'permission denied without a reason type': [
      { subtype: 'permission_denied', tool_name: 'Bash', message: 'nope' },
      [['tool', 'Bash', 'denied by unknown']],
    ],
    'permission denied without a tool name': [
      { subtype: 'permission_denied', message: 'nope' },
      [['tool', 'unknown', 'denied by unknown']],
    ],
    'task notification': [
      { subtype: 'task_notification', task_id: 't1', status: 'completed' },
      [['sdk', 'system/task_notification', 't1 completed']],
    ],
    'task updated': [
      { subtype: 'task_updated', task_id: 't1', patch: { status: 'paused' } },
      [['sdk', 'system/task_updated', 't1 paused']],
    ],
    'api retry': [
      { subtype: 'api_retry', attempt: 2, max_retries: 5 },
      [['sdk', 'system/api_retry', 'attempt 2 of 5']],
    ],
    'session state': [
      { subtype: 'session_state_changed', state: 'idle' },
      [['sdk', 'system/session_state_changed', 'idle']],
    ],
    'anything else': [{ subtype: 'brand_new' }, [['sdk', 'system/brand_new', null]]],
  };
  for (const [name, [fields, expected]] of Object.entries(cases)) {
    assert.deepEqual(lineOf({ type: 'system', ...fields }), expected, name);
  }
});

test('hook events that do not decide permissions are left out entirely', () => {
  const events = [
    'SessionStart',
    'UserPromptSubmit',
    'PostToolUse',
    'Stop',
    'SubagentStop',
    'Notification',
    'PreCompact',
  ];
  for (const hookEvent of events) {
    for (const subtype of ['hook_started', 'hook_progress', 'hook_response']) {
      const message = {
        type: 'system',
        subtype,
        hook_event: hookEvent,
        hook_name: `${hookEvent}:x`,
        outcome: 'error',
        exit_code: 1,
        stderr: 'secret',
      };
      assert.deepEqual(lineOf(message), [], `${hookEvent} ${subtype}`);
    }
  }
});

test('the permission hook events are all kept', () => {
  for (const hookEvent of ['PreToolUse', 'PermissionRequest', 'PermissionDenied']) {
    const lines = lineOf({
      type: 'system',
      subtype: 'hook_started',
      hook_event: hookEvent,
      hook_name: hookEvent,
    });
    assert.equal(lines.length, 1, hookEvent);
  }
});

test('assistant and user messages show block counts and tool names, never text or input', () => {
  const content = [
    { type: 'text', text: 'private words' },
    { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cat secrets' } },
    { type: 'tool_use', id: 't2', name: 'Read', input: { path: '/etc/shadow' } },
  ];
  const lines = lineOf({ type: 'assistant', message: { content } });
  assert.deepEqual(lines, [
    ['sdk', 'assistant', 'text x1, tool_use x2'],
    ['tool', 'Bash', 'requested'],
    ['tool', 'Read', 'requested'],
  ]);
  assert.equal(JSON.stringify(lines).includes('private words'), false);
  assert.equal(JSON.stringify(lines).includes('secrets'), false);
  assert.deepEqual(lineOf({ type: 'user', message: { content: 'plain string' } }), [
    ['sdk', 'user', null],
  ]);
  assert.deepEqual(
    lineOf({ type: 'user', message: { content: [{ type: 'tool_result' }, null, {}] } }),
    [['sdk', 'user', 'tool_result x1, unknown x2']],
  );
});

test('results and unknown messages are summarized', () => {
  assert.deepEqual(lineOf({ type: 'result', subtype: 'success', num_turns: 3, duration_ms: 90 }), [
    ['sdk', 'result/success', '3 turns, 90 ms'],
  ]);
  assert.deepEqual(lineOf({ type: 'mystery' }), [['sdk', 'mystery', null]]);
});

/** @param {string[]} [secrets] */
function setup(secrets = []) {
  let clock = 0;
  const trace = createTrace({ now: () => (clock += 1), scrub: createScrubber(secrets) });
  return trace;
}

test('entries are numbered from 1 and carry the time', () => {
  const trace = setup();
  trace.add('sdk', 'one');
  trace.add('error', 'two', 'why');
  assert.deepEqual(trace.all(), [
    { seq: 1, ts: 1, kind: 'sdk', title: 'one', detail: null },
    { seq: 2, ts: 2, kind: 'error', title: 'two', detail: 'why' },
  ]);
});

test('the ring keeps the newest entries and the numbering goes on', () => {
  const trace = setup();
  for (let i = 0; i < TRACE_MAX_ENTRIES + 3; i += 1) {
    trace.add('sdk', `entry ${i}`);
  }
  const entries = trace.all();
  assert.equal(entries.length, TRACE_MAX_ENTRIES);
  assert.deepEqual([entries[0].seq, entries[0].title], [4, 'entry 3']);
  assert.equal(entries.at(-1)?.seq, TRACE_MAX_ENTRIES + 3);
});

test('text is clamped', () => {
  const trace = setup();
  trace.add(
    'stderr',
    'x'.repeat(TRACE_TEXT_MAX_CHARS + 100),
    'y'.repeat(TRACE_TEXT_MAX_CHARS + 100),
  );
  const [entry] = trace.all();
  assert.equal(entry.title.length, TRACE_TEXT_MAX_CHARS);
  assert.equal(entry.detail?.length, TRACE_TEXT_MAX_CHARS);
  assert.equal(entry.title.endsWith('…'), true);
  trace.add('stderr', 'z'.repeat(TRACE_TEXT_MAX_CHARS));
  assert.equal(trace.all()[1].title.length, TRACE_TEXT_MAX_CHARS);
  assert.equal(trace.all()[1].title.endsWith('…'), false);
});

test('secrets are replaced everywhere, before clamping', () => {
  const trace = setup(['tok-1', 'tok-2']);
  trace.add('stderr', 'tok-1 and tok-2', `${'a'.repeat(TRACE_TEXT_MAX_CHARS - 2)}tok-1`);
  const [entry] = trace.all();
  assert.equal(entry.title, '[redacted] and [redacted]');
  assert.equal(entry.detail?.includes('tok-1'), false);
  assert.equal(JSON.stringify(entry).includes('tok-'), false);
});

test('credential shaped text is replaced even when no secret is listed', () => {
  const ghp = `ghp_${'a'.repeat(36)}`;
  const cases = {
    'anthropic key': ['sk-ant-api03-abcdefghijklmnop', '[redacted]'],
    'github token': [ghp, '[redacted]'],
    'fine grained github token': [`github_pat_${'A1_'.repeat(10)}`, '[redacted]'],
    'slack token': ['xoxb-1234-5678-abcdefgh', '[redacted]'],
    'aws key id': ['AKIA1234567890ABCDEF', '[redacted]'],
    jwt: ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl', '[redacted]'],
    'bearer header': ['Authorization: Bearer abcdefghijklmnop1234', 'Authorization: [redacted]'],
    'inside a sentence': [
      `failed with ${ghp} for the request`,
      'failed with [redacted] for the request',
    ],
    'text that needs nothing': ['spawn ENOENT', 'spawn ENOENT'],
  };
  for (const [name, [text, expected]] of Object.entries(cases)) {
    const trace = setup();
    trace.add('error', text, text);
    const [entry] = trace.all();
    assert.equal(entry.title, expected, name);
    assert.equal(entry.detail, expected, name);
  }
});

test('a credential that would cross the clamp is replaced whole, not cut in half', () => {
  const trace = setup();
  const padding = 'a'.repeat(TRACE_TEXT_MAX_CHARS - 10);
  trace.add('stderr', `${padding}ghp_${'b'.repeat(36)}`, `${padding}sk-ant-${'c'.repeat(40)}`);
  const [entry] = trace.all();
  assert.equal(entry.title, `${padding}[redacted]`);
  assert.equal(entry.detail, `${padding}[redacted]`);
});

test('listed secrets and credential shapes are replaced together', () => {
  const trace = setup(['listed-secret-value']);
  trace.add('stderr', `listed-secret-value ghp_${'d'.repeat(36)}`, null);
  assert.equal(trace.all()[0].title, '[redacted] [redacted]');
});

test('addMessage records every line of a message', () => {
  const trace = setup();
  trace.addMessage({ type: 'stream_event' });
  trace.addMessage({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Bash' }] },
  });
  assert.deepEqual(
    trace.all().map(({ kind, title }) => [kind, title]),
    [
      ['sdk', 'assistant'],
      ['tool', 'Bash'],
    ],
  );
});

test('subscribers get new entries until they unsubscribe, and all() is a copy', () => {
  const trace = setup();
  /** @type {number[]} */
  const seen = [];
  const unsubscribe = trace.subscribe((entry) => seen.push(entry.seq));
  trace.add('sdk', 'a');
  unsubscribe();
  trace.add('sdk', 'b');
  assert.deepEqual(seen, [1]);
  trace.all().pop();
  assert.equal(trace.all().length, 2);
});
