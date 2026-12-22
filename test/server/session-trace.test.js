import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOG_REASON_MAX_CHARS } from '../../src/server/constants.js';
import { findEvent } from '../helpers/session-events.js';
import { SECRET } from '../helpers/manager.js';
import { assistantToolUse, init, result, streamText, system } from '../helpers/sdk-fixtures.js';
import { startSession } from '../helpers/session.js';
import { settle } from '../helpers/wait.js';

/** @typedef {import('../../src/server/session.js').LiveSession} LiveSession */

test('Claude Code stderr is traced and handed to the debug log', async () => {
  const { session, query, lines } = await startSession();
  query.options.stderr('boom\n');
  assert.deepEqual(
    lines.filter((line) => line.includes('boom')),
    [`debug claude[${session.id.slice(0, 8)}] boom`],
  );
  assert.deepEqual(
    session.trace.all().map(({ kind, title, detail }) => [kind, title, detail]),
    [['stderr', 'stderr', 'boom']],
  );
});

test('the trace records raw messages, tool calls, hooks and server errors', async () => {
  const { session, query } = await startSession();
  query.emit(
    init({ model: 'opus', permissionMode: 'auto' }),
    ...streamText({ messageId: 'm', chunks: ['secret answer'] }),
    assistantToolUse({
      messageId: 'm2',
      toolUseId: 't1',
      name: 'Bash',
      input: { command: 'cat /etc/shadow' },
    }),
    system({
      subtype: 'hook_response',
      hook_event: 'PreToolUse',
      hook_name: 'PreToolUse:Bash',
      outcome: 'success',
      exit_code: 0,
    }),
    result(),
  );
  await settle();
  const ask = query.ask('Bash', { command: 'ls' });
  session.broker.decide(findEvent(session, 'permission_request').requestId, {
    decision: 'deny',
    scope: 'once',
  });
  await ask;
  query.fail(new Error('process died'));
  await settle();
  const lines = session.trace.all();
  assert.deepEqual(
    lines.map(({ kind, title, detail }) => [kind, title, detail]),
    [
      ['sdk', 'system/init', 'model opus, mode auto, 0 tools'],
      ['sdk', 'assistant', 'tool_use x1'],
      ['tool', 'Bash', 'requested'],
      ['hook', 'PreToolUse PreToolUse:Bash', 'success exit 0'],
      ['sdk', 'result/success', '1 turns, 1200 ms'],
      ['tool', 'Bash', 'asked the user'],
      ['tool', 'Bash', 'denied by user'],
      ['error', 'session failed', 'process died'],
    ],
  );
  assert.deepEqual(
    lines.map(({ seq }) => seq),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.equal(JSON.stringify(lines).includes('secret answer'), false);
  assert.equal(JSON.stringify(lines).includes('/etc/shadow'), false);
});

test('the trace never shows the access token', async () => {
  const { session, query } = await startSession();
  query.options.stderr(`connecting with ${SECRET}\n`);
  assert.equal(JSON.stringify(session.trace.all()).includes(SECRET), false);
  assert.equal(session.trace.all()[0].detail, 'connecting with [redacted]');
});

/** @param {LiveSession} session */
test('the failure log is scrubbed and clipped while the trace keeps the scrubbed text', async () => {
  const { session, query, lines } = await startSession();
  const token = 'sk-ant-api03-abcdefghijklmnop';
  query.fail(new Error(`${SECRET} ${token} ${'x'.repeat(2_000)}`));
  await settle();
  const [warning] = lines.filter((line) => line.startsWith('warn'));
  const shown = warning.slice(warning.indexOf('failed: ') + 'failed: '.length);
  assert.equal(shown.length, LOG_REASON_MAX_CHARS);
  assert.ok(shown.startsWith('[redacted] [redacted] xxx'));
  assert.equal(warning.includes(SECRET), false);
  const traced = JSON.stringify(session.trace.all());
  assert.equal(traced.includes(SECRET) || traced.includes(token), false);
});
