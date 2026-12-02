import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { openSse } from '../helpers/http.js';
import {
  assistantText,
  assistantToolUse,
  init,
  result,
  streamText,
  toolResult,
} from '../helpers/sdk-fixtures.js';
import { waitFor } from '../helpers/wait.js';

test('a full turn: stream, approval, tool result and turn end', async (t) => {
  const { agent, queries } = createFakeAgent();
  const { socketPath, token, call } = await startTestApp(t, { agent });

  const stream = await openSse(socketPath, { token });
  t.after(() => stream.close());
  await stream.take(3);

  const created = await call({
    method: 'POST',
    path: '/api/sessions',
    json: { prompt: 'Run the tests' },
  });
  assert.equal(created.status, 201);
  const { id: sessionId } = created.json.session;
  const [query] = queries;

  const opened = await stream.nextEvent('sessions');
  assert.equal(opened.data.sessions[0].status, 'running');

  const stream2 = await openSse(socketPath, { token, path: `/api/stream?session=${sessionId}` });
  t.after(() => stream2.close());
  const reset = await stream2.nextEvent('reset');
  assert.equal(reset.data.sessionId, sessionId);
  const userEvent = await stream2.nextEvent('event');
  assert.equal(userEvent.data.type, 'user');
  assert.equal(userEvent.data.text, 'Run the tests');

  assert.equal((await query.nextUserMessage()).message.content, 'Run the tests');
  query.emit(
    init({ sessionId }),
    ...streamText({ messageId: 'm1', chunks: ['Running ', 'now'] }),
    assistantText({ messageId: 'm1', uuid: 'a1', text: 'Running now' }),
    assistantToolUse({
      messageId: 'm2',
      uuid: 'a2',
      toolUseId: 'tool-1',
      name: 'Bash',
      input: { command: 'npm test' },
    }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  const ask = query.ask(
    'Bash',
    { command: 'npm test' },
    { toolUseID: 'tool-1', title: 'Run npm test' },
  );

  const types = [];
  let permission;
  while (!permission) {
    const { data } = await stream2.nextEvent('event');
    types.push(data.type);
    if (data.type === 'permission_request') {
      permission = data;
    }
  }
  assert.deepEqual(types, ['text_delta', 'text_delta', 'text', 'tool_use', 'permission_request']);
  assert.equal(permission.toolName, 'Bash');
  assert.equal(permission.title, 'Run npm test');

  const awaiting = await stream.nextEvent('sessions');
  assert.equal(
    awaiting.data.sessions[0].status === 'awaiting' || awaiting.data.sessions[0].pending === 1,
    true,
  );

  const decided = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/permissions/${permission.requestId}`,
    json: { decision: 'allow' },
  });
  assert.equal(decided.status, 200);
  const outcome = await ask;
  assert.equal(outcome.behavior, 'allow');
  assert.deepEqual(outcome.updatedInput, { command: 'npm test' });

  query.emit(toolResult({ toolUseId: 'tool-1', text: 'all green' }), result({ costUsd: 0.02 }));
  const seen = [];
  for (;;) {
    const { data } = await stream2.nextEvent('event');
    seen.push(data.type);
    if (data.type === 'turn_end') {
      assert.equal(data.ok, true);
      break;
    }
  }
  assert.deepEqual(seen, ['permission_resolved', 'tool_result', 'turn_end']);

  await waitFor(
    async () => (await call({ path: '/api/sessions' })).json.sessions[0].status === 'idle',
  );
  const { json } = await call({ path: '/api/sessions' });
  assert.equal(json.sessions[0].turns, 1);
  assert.equal(json.sessions[0].status, 'idle');
  assert.equal(json.sessions[0].costUsd, 0.02);
});

test('reconnecting mid-stream with Last-Event-ID yields no duplicates or gaps', async (t) => {
  const { agent, queries } = createFakeAgent();
  const { socketPath, token, createSession, open } = await startTestApp(t, { agent });
  const session = await createSession({ prompt: 'go' });
  const path = `/api/stream?session=${session.id}`;
  const observer = await open({ path });

  const first = await openSse(socketPath, { token, path });
  const seqs = [];
  await first.nextEvent('reset');
  seqs.push((await first.nextEvent('event')).data.seq);

  queries[0].emit(assistantText({ messageId: 'm', uuid: 'a', text: 'one' }));
  const one = await first.nextEvent('event');
  seqs.push(one.data.seq);
  first.close();

  queries[0].emit(assistantText({ messageId: 'm2', uuid: 'b', text: 'two' }));
  await observer.nextWhere((frame) => frame.event === 'event' && frame.data.text === 'two');

  const second = await openSse(socketPath, {
    token,
    path,
    headers: { 'Last-Event-ID': String(one.id) },
  });
  t.after(() => second.close());
  const replayed = await second.nextEvent('event');
  seqs.push(replayed.data.seq);
  queries[0].emit(assistantText({ messageId: 'm3', uuid: 'c', text: 'three' }));
  seqs.push((await second.nextEvent('event')).data.seq);

  assert.deepEqual(seqs, [1, 2, 3, 4]);
  assert.equal(replayed.data.text, 'two');
});

const UNJUDGED = {
  tool_name: 'Bash',
  tool_input: { command: 'make deploy' },
  tool_use_id: 'tool-9',
  reason: 'Classifier unavailable',
};

test('auto mode: a call the classifier could not judge is asked like any other and then retried', async (t) => {
  const { agent, queries } = createFakeAgent();
  const { socketPath, token, call } = await startTestApp(t, { agent });
  const created = await call({
    method: 'POST',
    path: '/api/sessions',
    json: { permissionMode: 'auto' },
  });
  const { id: sessionId } = created.json.session;
  const stream = await openSse(socketPath, { token, path: `/api/stream?session=${sessionId}` });
  t.after(() => stream.close());
  const [query] = queries;

  const denied = query.runHook('PermissionDenied', UNJUDGED, 'tool-9');
  let request;
  while (!request) {
    const { data } = await stream.nextEvent('event');
    request = data.type === 'permission_request' ? data : undefined;
  }
  assert.equal(request.kind, 'tool');
  assert.equal(request.toolName, 'Bash');
  assert.deepEqual(request.input, { command: 'make deploy' });
  assert.equal(request.defaultToNo, true);
  assert.match(request.decisionReason, /Classifier unavailable/);
  const waiting = await call({ path: '/api/sessions' });
  assert.deepEqual(
    [waiting.json.sessions[0].status, waiting.json.sessions[0].pending],
    ['awaiting', 1],
  );

  const decided = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/permissions/${request.requestId}`,
    json: { decision: 'allow' },
  });
  assert.equal(decided.status, 200);
  assert.deepEqual(await denied, [
    { hookSpecificOutput: { hookEventName: 'PermissionDenied', retry: true } },
  ]);

  const retry = { tool_name: 'Bash', tool_input: { command: 'make deploy' } };
  const [first] = await query.runHook('PreToolUse', retry, 'tool-9');
  assert.equal(first.hookSpecificOutput.permissionDecision, 'allow');
  assert.deepEqual(await query.runHook('PreToolUse', retry, 'tool-9'), [{}]);
});

test('auto mode: a refused call stays denied and an ordinary denial is not asked about', async (t) => {
  const { agent, queries } = createFakeAgent();
  const { socketPath, token, call } = await startTestApp(t, { agent });
  const created = await call({
    method: 'POST',
    path: '/api/sessions',
    json: { permissionMode: 'auto' },
  });
  const { id: sessionId } = created.json.session;
  const stream = await openSse(socketPath, { token, path: `/api/stream?session=${sessionId}` });
  t.after(() => stream.close());
  const [query] = queries;

  const refusals = [
    'Blocked by the classifier: destructive',
    'Classifier request blocked by a safety monitor - no verdict, do not retry',
  ];
  for (const reason of refusals) {
    assert.deepEqual(
      await query.runHook('PermissionDenied', { ...UNJUDGED, reason }, 'tool-9'),
      [{}],
      reason,
    );
    assert.equal((await call({ path: '/api/sessions' })).json.sessions[0].pending, 0, reason);
  }

  const denied = query.runHook('PermissionDenied', UNJUDGED, 'tool-9');
  let request;
  while (!request) {
    const { data } = await stream.nextEvent('event');
    request = data.type === 'permission_request' ? data : undefined;
  }
  await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/permissions/${request.requestId}`,
    json: { decision: 'deny' },
  });
  assert.deepEqual(await denied, [{}]);
  assert.deepEqual(
    await query.runHook(
      'PreToolUse',
      { tool_name: 'Bash', tool_input: { command: 'make deploy' } },
      'tool-9',
    ),
    [{}],
  );
});

test('an interrupt cancels a request raised from the denial hook', async (t) => {
  const { agent, queries } = createFakeAgent();
  const { call } = await startTestApp(t, { agent });
  const created = await call({ method: 'POST', path: '/api/sessions', json: { prompt: 'go' } });
  const denied = queries[0].runHook('PermissionDenied', UNJUDGED, 'tool-9');
  await waitFor(
    async () => (await call({ path: '/api/sessions' })).json.sessions[0].pending === 1,
    'the request',
  );
  await call({ method: 'POST', path: `/api/sessions/${created.json.session.id}/interrupt` });
  assert.deepEqual(await denied, [{}]);
});
