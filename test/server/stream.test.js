import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { LOCAL_HOST, openSse, openStalled, request } from '../helpers/http.js';
import {
  assistantText,
  assistantToolUse,
  backgroundTasks,
  init,
  system,
} from '../helpers/sdk-fixtures.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { settle, waitFor } from '../helpers/wait.js';

/** @param {string} sessionId */
const SESSION_QUERY = (sessionId) => `/api/stream?session=${sessionId}`;

/**
 * @param {import('node:test').TestContext} t
 * @param {Parameters<typeof createFakeAgent>[0]} [agentOptions]
 */
async function start(t, agentOptions) {
  const fake = createFakeAgent(agentOptions);
  const app = await startTestApp(t, { agent: fake.agent });
  const summary = await app.createSession();
  const { open } = app;
  const session = {
    id: summary.id,
    /** The id of the event log, which only a stream tells. */
    async logId() {
      const probe = await open({ path: SESSION_QUERY(summary.id) });
      const { data } = await probe.nextEvent('reset');
      probe.close();
      return String(data.logId);
    },
    /** @param {string} text */
    send: (text) =>
      app.call({
        method: 'POST',
        path: `/api/sessions/${summary.id}/messages`,
        json: { text },
      }),
  };
  return { ...fake, ...app, session, open };
}

/**
 * @param {Awaited<ReturnType<typeof openSse>>} stream
 * @param {number} seq
 */
const seenThrough = (stream, seq) =>
  stream.nextWhere((frame) => frame.event === 'event' && frame.data.seq >= seq);

/**
 * One event at a time, so that the observer's own queue never grows past the limit.
 * @param {{emit: (...messages: any[]) => void}} query
 * @param {Awaited<ReturnType<typeof openSse>>} observer
 * @param {number} total
 */
async function fillLog(query, observer, total) {
  for (let i = 0; i < total; i += 1) {
    query.emit(
      assistantText({
        messageId: `m${i}`,
        uuid: `u${i}`,
        text: String(i % 10).repeat(131_000),
      }),
    );
    await seenThrough(observer, i + 1);
  }
}

/** @param {number} count */
const notices = (count) =>
  Array.from({ length: count }, () => system({ subtype: 'compact_boundary' }));

test('a fresh connection gets retry, hello, sessions, reset and every retained event', async (t) => {
  const { session, queries, open } = await start(t);
  queries[0].emit(assistantText({ messageId: 'm', uuid: 'u', text: 'one' }), ...notices(1));
  await settle();
  const logId = await session.logId();
  const stream = await open({ path: SESSION_QUERY(session.id) });
  const frames = await stream.take(7);
  assert.deepEqual(frames[0], { retry: '2000' });
  assert.equal(frames[1].event, 'hello');
  assert.deepEqual(
    { ...frames[1].data, bootId: typeof frames[1].data.bootId },
    { protocol: 1, version: '0.0.0-test', bootId: 'string', heartbeatMs: 15000 },
  );
  assert.equal(frames[2].event, 'sessions');
  assert.equal(frames[2].data.sessions[0].id, session.id);
  assert.equal(frames[3].event, 'reset');
  assert.deepEqual(frames[3].data, { sessionId: session.id, logId, trimmed: false });
  assert.deepEqual(
    frames.slice(4, 6).map((frame) => [frame.id, frame.event, frame.data.seq, frame.data.type]),
    [
      [`${logId}-1`, 'event', 1, 'text'],
      [`${logId}-2`, 'event', 2, 'notice'],
    ],
  );
});

test('every connection ends its replay with the current task list, never numbered', async (t) => {
  const { session, queries, open } = await start(t);
  queries[0].emit(...notices(2), backgroundTasks([{ id: 'bash-1', description: 'npm run dev' }]));
  await settle();
  const logId = await session.logId();
  const cases = {
    'fresh connection': {},
    'valid Last-Event-ID': { 'Last-Event-ID': `${logId}-1` },
    'stale Last-Event-ID': { 'Last-Event-ID': 'garbage' },
  };
  for (const [name, headers] of Object.entries(cases)) {
    const stream = await open({ path: SESSION_QUERY(session.id), headers });
    const { data, id } = await stream.nextEvent('tasks');
    assert.equal(id, undefined, name);
    assert.equal(data.sessionId, session.id, name);
    assert.deepEqual(
      data.tasks.map((/** @type {any} */ task) => [task.taskId, task.kind, task.description]),
      [['bash-1', 'shell', 'npm run dev']],
      name,
    );
  }
});

test('task changes are streamed as full snapshots', async (t) => {
  const { session, queries, open } = await start(t);
  const stream = await open({ path: SESSION_QUERY(session.id) });
  assert.deepEqual((await stream.nextEvent('tasks')).data.tasks, []);
  queries[0].emit(backgroundTasks([{ id: 'a' }, { id: 'b', type: 'local_agent' }]));
  const added = await stream.nextEvent('tasks');
  assert.deepEqual(
    added.data.tasks.map((/** @type {any} */ task) => [task.taskId, task.kind]),
    [
      ['a', 'shell'],
      ['b', 'subagent'],
    ],
  );
  queries[0].emit(backgroundTasks([{ id: 'b', type: 'local_agent' }]));
  const removed = await stream.nextEvent('tasks');
  assert.deepEqual(
    removed.data.tasks.map((/** @type {any} */ task) => task.taskId),
    ['b'],
  );
  assert.equal(removed.id, undefined);
});

test('the trace is sent only to clients that ask, ring first and then live, never numbered', async (t) => {
  const { session, queries, open } = await start(t);
  queries[0].emit(system({ subtype: 'compact_boundary' }));
  await settle();
  const quiet = await open({ path: SESSION_QUERY(session.id) });
  const traced = await open({ path: `${SESSION_QUERY(session.id)}&trace=1` });
  const replay = await traced.nextEvent('trace');
  assert.equal(replay.id, undefined);
  assert.deepEqual(
    {
      sessionId: replay.data.sessionId,
      title: replay.data.entry.title,
      seq: replay.data.entry.seq,
    },
    { sessionId: session.id, title: 'system/compact_boundary', seq: 1 },
  );
  queries[0].emit(system({ subtype: 'compact_boundary' }));
  const live = await traced.nextEvent('trace');
  assert.equal(live.data.entry.seq, 2);
  await quiet.nextEvent('tasks');
  await settle();
  assert.equal(
    quiet.pending().some((frame) => frame.event === 'trace'),
    false,
  );
});

test('a trace stream replays the whole ring after the task list on every connect', async (t) => {
  const { session, queries, open } = await start(t);
  queries[0].emit(...notices(3));
  await settle();
  const logId = await session.logId();
  const cases = {
    'fresh connection': { headers: {}, frameCount: 13 },
    'valid Last-Event-ID': {
      headers: { 'Last-Event-ID': `${logId}-3` },
      frameCount: 9,
    },
  };
  for (const [name, { headers, frameCount }] of Object.entries(cases)) {
    const stream = await open({ path: `${SESSION_QUERY(session.id)}&trace=1`, headers });
    const names = (await stream.take(frameCount)).map((frame) => frame.event);
    assert.equal(names.indexOf('tasks') < names.indexOf('trace'), true, name);
    assert.deepEqual(names.filter((event) => event === 'trace').length, 3, name);
  }
});

test('the access token never reaches a trace stream', async (t) => {
  const { session, queries, open, token } = await start(t);
  queries[0].options.stderr(`connecting with ${token}\n`);
  const stream = await open({ path: `${SESSION_QUERY(session.id)}&trace=1` });
  const { data } = await stream.nextEvent('trace');
  assert.equal(data.entry.detail, 'connecting with [redacted]');
  assert.equal(JSON.stringify(data).includes(token), false);
});

test('the trace needs a session and the value 1', async (t) => {
  const { session, call } = await start(t);
  const cases = {
    'without a session': '/api/stream?trace=1',
    'other value': `${SESSION_QUERY(session.id)}&trace=true`,
    empty: `${SESSION_QUERY(session.id)}&trace=`,
  };
  for (const [name, path] of Object.entries(cases)) {
    assert.equal((await call({ path })).status, 400, name);
  }
});

test('a valid Last-Event-ID replays only newer events, without a reset', async (t) => {
  const { session, queries, open } = await start(t);
  queries[0].emit(...notices(3));
  await settle();
  const logId = await session.logId();
  const stream = await open({
    path: SESSION_QUERY(session.id),
    headers: { 'Last-Event-ID': `${logId}-2` },
  });
  const frames = await stream.take(4);
  assert.deepEqual(
    frames.slice(1).map((frame) => frame.event),
    ['hello', 'sessions', 'event'],
  );
  assert.equal(frames[3].data.seq, 3);
  queries[0].emit(...notices(1));
  const live = await stream.nextEvent('event');
  assert.deepEqual([live.data.seq, live.id], [4, `${logId}-4`]);
});

test('an id at the end of the log replays nothing', async (t) => {
  const { session, queries, open } = await start(t);
  queries[0].emit(...notices(2));
  await settle();
  const logId = await session.logId();
  const stream = await open({
    path: SESSION_QUERY(session.id),
    headers: { 'Last-Event-ID': `${logId}-2` },
  });
  await stream.nextEvent('models');
  await settle();
  assert.deepEqual(stream.pending(), []);
});

test('unusable Last-Event-ID values force a reset', async (t) => {
  const { session, queries, open } = await start(t);
  queries[0].emit(...notices(3));
  await settle();
  const logId = await session.logId();
  const cases = {
    'foreign log id': 'ffffffffffffffff-1',
    'future seq': `${logId}-4`,
    malformed: 'garbage',
    'missing seq': `${logId}-`,
    'upper case log id': `${logId.toUpperCase()}-1`.replace(/[a-f]/g, 'A'),
  };
  for (const [name, header] of Object.entries(cases)) {
    const stream = await open({
      path: SESSION_QUERY(session.id),
      headers: { 'Last-Event-ID': header },
    });
    const frames = await stream.take(7);
    assert.equal(frames[3].event, 'reset', name);
    assert.equal(frames.slice(4).length, 3, name);
  }
});

test('an id older than the evicted range forces a reset', async (t) => {
  const { session, queries, open } = await start(t);
  const observer = await open({ path: SESSION_QUERY(session.id) });
  queries[0].emit(...notices(5_006));
  await seenThrough(observer, 5_006);
  const logId = await session.logId();
  const stream = await open({
    path: SESSION_QUERY(session.id),
    headers: { 'Last-Event-ID': `${logId}-2` },
  });
  const frames = await stream.take(4);
  assert.equal(frames[3].event, 'reset');
  assert.equal(frames[3].data.trimmed, true);
});

test('an unknown session yields session_gone and the stream stays open for summaries', async (t) => {
  const { session, open } = await start(t);
  const stream = await open({ path: SESSION_QUERY('55555555-5555-4555-8555-555555555555') });
  const frames = await stream.take(4);
  assert.equal(frames[3].event, 'session_gone');
  assert.equal(frames[3].data.sessionId, '55555555-5555-4555-8555-555555555555');
  await session.send('trigger a summary change');
  assert.equal((await stream.nextEvent('sessions')).data.sessions[0].status, 'running');
  assert.equal(stream.isClosed(), false);
});

test('a malformed session id is a 400', async (t) => {
  const { call } = await start(t);
  assert.equal((await call({ path: '/api/stream?session=nope' })).status, 400);
  assert.equal((await call({ path: '/api/stream?other=1' })).status, 400);
});

test('progress is streamed but never logged, and closing the session sends session_gone', async (t) => {
  const { session, queries, open, call } = await start(t);
  const stream = await open({ path: SESSION_QUERY(session.id) });
  await stream.nextEvent('models');
  queries[0].emit({ type: 'tool_progress', tool_use_id: 't', elapsed_time_seconds: 4 });
  const progress = await stream.nextEvent('progress');
  assert.deepEqual(progress.data, { toolUseId: 't', elapsedSeconds: 4 });
  assert.equal(progress.id, undefined);
  queries[0].emit(...notices(1));
  assert.equal((await stream.nextEvent('event')).data.seq, 1);

  assert.equal((await call({ method: 'DELETE', path: `/api/sessions/${session.id}` })).status, 204);
  assert.equal((await stream.nextEvent('session_gone')).data.sessionId, session.id);
});

test('the models are replayed, then pushed once Claude Code lists them', async (t) => {
  const { session, queries, open } = await start(t, { models: new Error('not ready') });
  const stream = await open({ path: SESSION_QUERY(session.id) });
  assert.deepEqual((await stream.nextEvent('models')).data, { sessionId: session.id, models: [] });
  queries[0].models = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default' },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet' },
  ];
  queries[0].emit(init());
  const pushed = await stream.nextEvent('models');
  assert.deepEqual(
    pushed.data.models.map((/** @type {{value: string}} */ option) => option.value),
    ['default', 'sonnet'],
  );
  assert.equal(pushed.id, undefined);
});

test('a stream following a session nothing was sent to keeps it open until the stream ends', async (t) => {
  const fake = createFakeAgent();
  const app = await startTestApp(t, { agent: fake.agent, unstartedIdleMs: 200 });
  const liveIds = async () =>
    (await app.call({ path: '/api/sessions' })).json.sessions.map(
      (/** @type {{id: string}} */ session) => session.id,
    );
  const followed = await app.createSession();
  const stream = await app.open({ path: SESSION_QUERY(followed.id) });
  await stream.nextEvent('models');

  const unfollowed = await app.createSession();
  await waitFor(async () => !(await liveIds()).includes(unfollowed.id), 'the unfollowed close');
  assert.deepEqual(await liveIds(), [followed.id]);

  stream.close();
  await waitFor(async () => (await liveIds()).length === 0, 'the followed close');
});

test('summaries are pushed to every stream when a session changes', async (t) => {
  const { session, open } = await start(t);
  const first = await open();
  const second = await open({ path: SESSION_QUERY(session.id) });
  await first.take(3);
  await second.take(4);
  await session.send('hello');
  for (const stream of [first, second]) {
    const { data } = await stream.nextEvent('sessions');
    assert.equal(data.sessions[0].title, 'hello');
  }
});

test('a change to the past sessions is pushed with a new historyRevision', async (t) => {
  const dir = await makeTmpDir(t);
  const sessionId = '66666666-6666-4666-8666-666666666666';
  const fake = createFakeAgent({
    past: [{ sessionId, summary: 'old', lastModified: 10, cwd: dir }],
  });
  const app = await startTestApp(t, { agent: fake.agent, dir });
  const stream = await openSse(app.socketPath, { token: app.token });
  t.after(() => stream.close());
  assert.deepEqual((await stream.nextEvent('sessions')).data, {
    sessions: [],
    historyRevision: 0,
    quota: null,
  });

  const archive = await app.call({
    method: 'POST',
    path: `/api/history/${sessionId}/archive`,
    json: { archived: true },
  });
  assert.equal(archive.status, 200);
  assert.deepEqual((await stream.nextEvent('sessions')).data, {
    sessions: [],
    historyRevision: 1,
    quota: null,
  });

  const dryRun = await app.call({
    method: 'POST',
    path: '/api/history/cleanup',
    json: { action: 'delete', olderThanDays: 0, includeArchived: true, dryRun: true },
  });
  assert.deepEqual(dryRun.json, { count: 1, ids: [sessionId] });
  const real = await app.call({
    method: 'POST',
    path: '/api/history/cleanup',
    json: { action: 'delete', olderThanDays: 0, includeArchived: true },
  });
  assert.deepEqual(real.json, { count: 1, ids: [sessionId] });
  assert.deepEqual((await stream.nextEvent('sessions')).data, {
    sessions: [],
    historyRevision: 2,
    quota: null,
  });
  assert.deepEqual((await app.call({ path: '/api/sessions' })).json, {
    sessions: [],
    historyRevision: 2,
    quota: null,
  });
});

test('a ninth stream is refused with 429 and no open stream is evicted', async (t) => {
  const { socketPath, token, open } = await start(t);
  const streams = /** @type {Awaited<ReturnType<typeof open>>[]} */ ([]);
  for (let i = 0; i < 8; i += 1) {
    streams.push(await open());
  }
  await Promise.all(streams.map((stream) => stream.take(3)));

  const refused = await request(socketPath, { path: '/api/stream', token });
  assert.equal(refused.status, 429);
  assert.equal(refused.json.error.code, 'too_many_streams');
  assert.match(refused.headers['content-type'] ?? '', /^application\/json/);
  assert.equal(refused.text.includes('event:'), false);
  assert.deepEqual(
    streams.map((stream) => stream.isClosed()),
    Array(8).fill(false),
  );

  streams[0].close();
  await waitFor(() => streams[0].isClosed(), 'the first stream to close');
  /** @type {Awaited<ReturnType<typeof open>> | undefined} */
  let replacement;
  await waitFor(async () => {
    replacement = await open();
    return replacement.status === 200;
  }, 'a free slot');
  await replacement?.take(3);
});

test('shutdown ends open streams', async (t) => {
  const { app, open } = await start(t);
  const stream = await open();
  await stream.take(3);
  await app.close();
  await waitFor(() => stream.isClosed(), 'the stream to close');
});

test('replaying more than 1 MiB to a slow reader delivers every event in order', async (t) => {
  const { session, queries, open } = await start(t);
  const total = 12;
  const observer = await open({ path: SESSION_QUERY(session.id) });
  await fillLog(queries[0], observer, total);
  const stream = await open({ path: SESSION_QUERY(session.id) });
  const frames = await stream.take(4 + total);
  const seqs = frames.filter((frame) => frame.event === 'event').map((frame) => frame.data.seq);
  assert.equal(seqs.length, total);
  assert.deepEqual(
    seqs,
    [...seqs].sort((a, b) => a - b),
  );
});

test('a pending approval survives log eviction and is replayed on reconnect', async (t) => {
  const { session, queries, open, call } = await start(t);
  const observer = await open({ path: SESSION_QUERY(session.id) });
  const asking = queries[0].ask('Bash', { command: 'ls' });
  queries[0].emit(...notices(5_006));
  await seenThrough(observer, 5_007);
  const stream = await open({ path: SESSION_QUERY(session.id) });
  const frames = await stream.take(5);
  assert.equal(frames[4].data.type, 'permission_request');
  const decided = await call({
    method: 'POST',
    path: `/api/sessions/${session.id}/permissions/${frames[4].data.requestId}`,
    json: { decision: 'deny' },
  });
  assert.equal(decided.status, 200);
  assert.equal((await asking).behavior, 'deny');
});

test('the MCP servers are replayed on connect and pushed to every stream when they change', async (t) => {
  const { session, mcp, open } = await start(t);
  mcp.servers = [{ name: 'github', status: 'connected', tools: [{ name: 'a' }, { name: 'b' }] }];
  const first = await open({ path: SESSION_QUERY(session.id) });
  const replayed = await first.nextEvent('mcp');
  assert.deepEqual(replayed.data, { sessionId: session.id, servers: [] });
  assert.equal(replayed.id, undefined);
  const connected = await first.nextEvent('mcp');
  assert.equal(connected.id, undefined);
  assert.deepEqual(connected.data.servers, [{ name: 'github', status: 'connected', toolCount: 2 }]);

  mcp.servers[0].status = 'failed';
  mcp.servers[0].error = 'boom';
  const second = await open({ path: SESSION_QUERY(session.id) });
  assert.deepEqual(
    (await second.nextEvent('mcp')).data.servers.map((/** @type {any} */ server) => server.status),
    ['connected'],
  );
  for (const stream of [first, second]) {
    const changed = await stream.nextEvent('mcp');
    assert.deepEqual(
      changed.data.servers.map((/** @type {any} */ server) => [server.status, server.error]),
      [['failed', 'boom']],
    );
  }
});

test('events emitted while the replay is still being written follow it in order, none lost or repeated', async (t) => {
  const { session, queries, open } = await start(t);
  const total = 12;
  const live = 3;
  const observer = await open({ path: SESSION_QUERY(session.id) });
  await fillLog(queries[0], observer, total);
  const stream = await open({ path: SESSION_QUERY(session.id) });
  queries[0].emit(...notices(live));
  /** @type {number[]} */
  const seqs = [];
  while (seqs.length < total + live) {
    const frame = await stream.next();
    if (frame.event === 'event') {
      seqs.push(frame.data.seq);
    }
  }
  assert.deepEqual(
    seqs,
    Array.from({ length: total + live }, (_item, i) => i + 1),
  );
  queries[0].emit(...notices(1));
  assert.equal((await stream.nextEvent('event')).data.seq, total + live + 1);
});

test('a client that stops reading is cut once the queued frames pass the limit, and the others carry on', async (t) => {
  const { session, queries, open, socketPath, token } = await start(t);
  const total = 16;
  const stalled = await openStalled(
    socketPath,
    `GET ${SESSION_QUERY(session.id)} HTTP/1.1\r\nHost: ${LOCAL_HOST}\r\nAuthorization: Bearer ${token}\r\n\r\n`,
  );
  t.after(() => stalled.close());
  const observer = await open({ path: SESSION_QUERY(session.id) });
  await fillLog(queries[0], observer, total);
  const received = await stalled.resume();
  assert.ok(received.startsWith('HTTP/1.1 200'));
  assert.ok((received.match(/^event: event$/gm) ?? []).length < total);

  const logId = await session.logId();
  const resumed = await open({
    path: SESSION_QUERY(session.id),
    headers: { 'Last-Event-ID': `${logId}-${total - 1}` },
  });
  assert.equal((await resumed.nextEvent('event')).data.seq, total);
});

test('one frame above the buffer limit is streamed without cutting the stream', async (t) => {
  const { session, queries, open } = await start(t);
  const stream = await open({ path: SESSION_QUERY(session.id) });
  const edits = Array.from({ length: 12 }, (_item, index) => ({
    old_string: String(index % 10).repeat(131_000),
    new_string: 'x'.repeat(131_000),
  }));
  queries[0].emit(
    assistantToolUse({
      messageId: 'm1',
      uuid: 'u1',
      toolUseId: 't1',
      name: 'MultiEdit',
      input: { file_path: '/x', edits },
    }),
  );
  await seenThrough(stream, 1);
  assert.equal(stream.isClosed(), false);
});
