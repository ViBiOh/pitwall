import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createApp } from '../../src/server/app.js';
import { MAX_SESSIONS } from '../../src/server/constants.js';
import { statePaths } from '../../src/server/state-paths.js';
import { errorCode, startStaticTestApp } from '../helpers/app.js';
import { createRecordingLogger } from '../helpers/log.js';
import { imageBytes } from '../helpers/images.js';
import { backgroundTasks, init } from '../helpers/sdk-fixtures.js';
import { settle } from '../helpers/wait.js';

const UUID = '33333333-3333-4333-8333-333333333333';

test('validation: strict bodies', async (t) => {
  const { call } = await startStaticTestApp(t);
  const cases = {
    'unknown key': { json: { prompt: 'hi', extra: 1 } },
    'wrong type': { json: { prompt: 5 } },
    'blank prompt': { json: { prompt: '   ' } },
    'oversized prompt': { json: { prompt: 'a'.repeat(200_001) } },
    'bad resume uuid': { json: { resume: 'nope' } },
    'unknown mode': { json: { permissionMode: 'yolo' } },
    array: { json: [] },
    'proto key': { raw: '{"__proto__":{"prompt":"x"}}' },
    'constructor key': { raw: '{"constructor":{}}' },
  };
  for (const [name, body] of Object.entries(cases)) {
    const response = await call({
      method: 'POST',
      path: '/api/sessions',
      headers: { 'Content-Type': 'application/json' },
      ...body,
    });
    assert.equal(response.status, 400, name);
    assert.equal(errorCode(response), 'bad_request', name);
  }
});

test('validation: bypassPermissions needs --allow-bypass', async (t) => {
  const { call } = await startStaticTestApp(t);
  const created = await call({
    method: 'POST',
    path: '/api/sessions',
    json: { permissionMode: 'bypassPermissions' },
  });
  assert.equal(created.status, 403);
  assert.equal(errorCode(created), 'bypass_disabled');

  const { json } = await call({ method: 'POST', path: '/api/sessions', json: {} });
  const mode = await call({
    method: 'POST',
    path: `/api/sessions/${json.session.id}/mode`,
    json: { permissionMode: 'bypassPermissions' },
  });
  assert.equal(mode.status, 403);
  assert.equal(
    (
      await call({
        method: 'POST',
        path: `/api/sessions/${json.session.id}/mode`,
        json: { permissionMode: 'nope' },
      })
    ).status,
    400,
  );
});

test('with --allow-bypass the mode is accepted', async (t) => {
  const modes = ['default', 'bypassPermissions'];
  const { call } = await startStaticTestApp(t, {
    app: { config: { permissionModes: modes, allowBypass: true } },
  });
  const response = await call({
    method: 'POST',
    path: '/api/sessions',
    json: { permissionMode: 'bypassPermissions' },
  });
  assert.equal(response.status, 201);
  assert.equal(response.json.session.permissionMode, 'bypassPermissions');
});

test('the shell flag of a body runs a command instead of sending a message', async (t) => {
  const { call, shell, queries } = await startStaticTestApp(t);
  const created = await call({
    method: 'POST',
    path: '/api/sessions',
    json: { prompt: 'git status', shell: true },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.session.status, 'running');
  const { id: sessionId } = created.json.session;
  const path = `/api/sessions/${sessionId}/messages`;
  const sent = await call({ method: 'POST', path, json: { text: 'ls -la', shell: true } });
  assert.equal(sent.status, 202);
  assert.deepEqual(
    shell.runs.map((run) => run.command),
    ['git status'],
  );
  shell.runs[0].finish({ stdout: 'clean' });
  assert.deepEqual(
    (await queries[0].nextUserMessage()).message.content.map(
      (/** @type {any} */ block) => block.text,
    ),
    [
      '<bash-input>git status</bash-input>',
      '<bash-stdout>clean</bash-stdout><bash-stderr></bash-stderr>',
    ],
  );

  for (const json of [
    { text: '  ', shell: true },
    { text: 'ls', shell: 'yes' },
    { text: 'ls', shell: true, images: [{ mediaType: 'image/png', data: 'AA==' }] },
  ]) {
    assert.equal((await call({ method: 'POST', path, json })).status, 400, JSON.stringify(json));
  }
});

test('routes: info and session lifecycle', async (t) => {
  const { call, config, queries } = await startStaticTestApp(t);
  const info = await call({ path: '/api/info' });
  assert.deepEqual(info.json, {
    version: '0.0.0-test',
    host: 'test-host',
    name: 'test-name',
    remote: null,
    platform: process.platform,
    root: config.root,
    defaultCwd: config.cwd,
    favorites: [],
    projects: [],
    harnesses: [
      {
        id: 'claude',
        label: 'Claude Code',
        modes: true,
        fork: true,
        compact: true,
        mcpToggle: true,
        resumeCommand: 'claude --resume',
      },
    ],
    defaultHarness: null,
    permissionModes: config.permissionModes,
    defaultPermissionMode: 'default',
    defaultEffort: 'medium',
    limits: {
      maxPromptChars: 200_000,
      maxSessions: MAX_SESSIONS,
      maxImages: 4,
      maxImageBytes: 5_242_880,
      imageMediaTypes: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
      maxFiles: 4,
      maxFileBytes: 262_144,
      fileExtensions: ['.json', '.yaml', '.yml', '.toml', '.csv', '.md', '.txt'],
      traceMaxEntries: 500,
      cleanupMaxSessions: 1000,
      maxTitleChars: 80,
      maxAnswerChars: 4000,
      maxFeedbackChars: 2000,
      historyMaxLimit: 100,
      recentMs: 120_000,
    },
    themes: [],
  });

  const created = await call({ method: 'POST', path: '/api/sessions', json: { prompt: 'hello' } });
  assert.equal(created.status, 201);
  const { id: sessionId } = created.json.session;
  assert.equal(created.json.session.title, 'hello');
  assert.equal((await call({ path: '/api/sessions' })).json.sessions[0].id, sessionId);

  const sent = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/messages`,
    json: { text: 'more' },
  });
  assert.equal(sent.status, 202);
  assert.match(sent.json.uuid, /^[0-9a-f-]{36}$/);
  assert.equal((await queries[0].nextUserMessage()).message.content, 'hello');
  assert.equal((await queries[0].nextUserMessage()).message.content, 'more');

  for (const body of [{}, { text: '' }, { text: 'x', extra: true }]) {
    assert.equal(
      (await call({ method: 'POST', path: `/api/sessions/${sessionId}/messages`, json: body }))
        .status,
      400,
    );
  }

  const sendNow = `/api/sessions/${sessionId}/messages/${randomUUID()}/send-now`;
  const asked = await call({ method: 'POST', path: sendNow });
  assert.equal(asked.status, 202, 'a message that no longer waits needs nothing');
  assert.equal((await call({ method: 'POST', path: sendNow, json: { x: 1 } })).status, 400);

  const interrupted = await call({ method: 'POST', path: `/api/sessions/${sessionId}/interrupt` });
  assert.equal(interrupted.status, 202);
  assert.equal(queries[0].calls.interrupt, 1);
  assert.equal(
    (await call({ method: 'POST', path: `/api/sessions/${sessionId}/interrupt`, json: { x: 1 } }))
      .status,
    400,
  );

  queries[0].emit(backgroundTasks([{ id: 'bash-1' }]));
  await settle();
  const tasks = `/api/sessions/${sessionId}/tasks`;
  assert.equal((await call({ method: 'POST', path: `${tasks}/bash-1/stop` })).status, 202);
  assert.deepEqual(queries[0].calls.stopTask, ['bash-1']);
  assert.equal((await call({ method: 'POST', path: `${tasks}/bash-9/stop` })).status, 404);
  assert.equal(
    (await call({ method: 'POST', path: `${tasks}/bash-1/stop`, json: { x: 1 } })).status,
    400,
  );

  const mode = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/mode`,
    json: { permissionMode: 'plan' },
  });
  assert.deepEqual(mode.json, { permissionMode: 'plan' });
  queries[0].modeResult = new Error('refused');
  const refused = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/mode`,
    json: { permissionMode: 'auto' },
  });
  assert.equal(refused.status, 409);
  assert.equal(errorCode(refused), 'mode_rejected');

  queries[0].emit(init());
  await settle();
  /** @type {Record<string, {json: unknown, status: number, code?: string, model?: string}>} */
  const modelCases = {
    'an offered model': { json: { model: 'sonnet' }, status: 200, model: 'sonnet' },
    'a model the session does not offer': {
      json: { model: 'claude-other' },
      status: 400,
      code: 'bad_request',
    },
    'no model': { json: {}, status: 400, code: 'bad_request' },
    'an extra field': { json: { model: 'sonnet', x: 1 }, status: 400, code: 'bad_request' },
  };
  for (const [name, { json, status, code, model }] of Object.entries(modelCases)) {
    const response = await call({ method: 'POST', path: `/api/sessions/${sessionId}/model`, json });
    assert.equal(response.status, status, name);
    if (code !== undefined) {
      assert.equal(errorCode(response), code, name);
    }
    if (model !== undefined) {
      assert.deepEqual(response.json, { model }, name);
    }
  }
  queries[0].modelError = new Error('refused');
  const refusedModel = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/model`,
    json: { model: 'default' },
  });
  assert.equal(refusedModel.status, 409);
  assert.equal(errorCode(refusedModel), 'model_rejected');

  /** @type {Record<string, {json: unknown, status: number, code?: string}>} */
  const effortCases = {
    'a known level': { json: { effort: 'high' }, status: 200 },
    'no level': { json: { effort: null }, status: 400, code: 'bad_request' },
    'an unknown level': { json: { effort: 'turbo' }, status: 400, code: 'bad_request' },
  };
  for (const [name, { json, status, code }] of Object.entries(effortCases)) {
    const response = await call({
      method: 'POST',
      path: `/api/sessions/${sessionId}/effort`,
      json,
    });
    assert.equal(response.status, status, name);
    if (code === undefined) {
      assert.deepEqual(response.json, json, name);
    } else {
      assert.equal(errorCode(response), code, name);
    }
  }
  queries[0].settingsError = new Error('refused');
  const refusedEffort = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/effort`,
    json: { effort: 'low' },
  });
  assert.equal(refusedEffort.status, 409);
  assert.equal(errorCode(refusedEffort), 'effort_rejected');

  const removed = await call({ method: 'DELETE', path: `/api/sessions/${sessionId}` });
  assert.equal(removed.status, 204);
  assert.equal(removed.text, '');
  assert.equal(queries[0].calls.close, 1);
  assert.equal((await call({ method: 'DELETE', path: `/api/sessions/${sessionId}` })).status, 404);
  assert.equal(
    (
      await call({
        method: 'POST',
        path: `/api/sessions/${sessionId}/messages`,
        json: { text: 'x' },
      })
    ).status,
    404,
  );
});

test('routes: sending to a failed session is a 409 not_live', async (t) => {
  const { call, queries } = await startStaticTestApp(t);
  const { json } = await call({ method: 'POST', path: '/api/sessions', json: {} });
  queries[0].fail(new Error('dead'));
  await settle();
  const response = await call({
    method: 'POST',
    path: `/api/sessions/${json.session.id}/messages`,
    json: { text: 'x' },
  });
  assert.equal(response.status, 409);
  assert.equal(errorCode(response), 'not_live');
});

test('routes: resume errors', async (t) => {
  const { call } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: [{ sessionId: UUID, summary: 's', lastModified: 1, cwd: root }],
    }),
  });
  assert.equal(
    (
      await call({
        method: 'POST',
        path: '/api/sessions',
        json: { resume: '44444444-4444-4444-8444-444444444444' },
      })
    ).status,
    404,
  );
  assert.equal(
    (await call({ method: 'POST', path: '/api/sessions', json: { resume: UUID } })).status,
    201,
  );
  const again = await call({ method: 'POST', path: '/api/sessions', json: { resume: UUID } });
  assert.equal(again.status, 409);
  assert.equal(errorCode(again), 'already_live');
});

test('routes: one session more than MAX_SESSIONS is a 429', async (t) => {
  const { call } = await startStaticTestApp(t);
  for (let i = 0; i < MAX_SESSIONS; i += 1) {
    assert.equal((await call({ method: 'POST', path: '/api/sessions', json: {} })).status, 201);
  }
  const extra = await call({ method: 'POST', path: '/api/sessions', json: {} });
  assert.equal(extra.status, 429);
  assert.equal(errorCode(extra), 'too_many_sessions');
});

test('routes: permission decisions validate against the request', async (t) => {
  const { call, queries, open, createSession } = await startStaticTestApp(t);
  const session = await createSession();
  const base = `/api/sessions/${session.id}/permissions`;
  const stream = await open({ path: `/api/stream?session=${session.id}` });
  const asking = queries[0].ask('Bash', { command: 'ls' });
  const logged = (
    await stream.nextWhere(
      (frame) => frame.event === 'event' && frame.data.type === 'permission_request',
    )
  ).data;
  assert.equal((await call({ path: '/api/sessions' })).json.sessions[0].pending, 1);
  const url = `${base}/${logged.requestId}`;

  const bad = {
    'unknown key': { decision: 'allow', extra: 1 },
    'bad decision': { decision: 'maybe' },
    'session scope without suggestions': { decision: 'allow', scope: 'session' },
    'scope on deny': { decision: 'deny', scope: 'once' },
    'message on allow': { decision: 'allow', message: 'x' },
    'answers on a tool': { decision: 'allow', answers: { q: 'a' } },
    'oversized message': { decision: 'deny', message: 'm'.repeat(2_001) },
  };
  for (const [name, body] of Object.entries(bad)) {
    const response = await call({ method: 'POST', path: url, json: body });
    assert.equal(response.status, 400, name);
  }
  assert.equal(
    (await call({ method: 'POST', path: `${base}/${UUID}`, json: { decision: 'allow' } })).status,
    404,
  );

  const allowed = await call({ method: 'POST', path: url, json: { decision: 'allow' } });
  assert.equal(allowed.status, 200);
  assert.equal((await asking).behavior, 'allow');
  assert.equal(
    (await call({ method: 'POST', path: url, json: { decision: 'allow' } })).status,
    404,
  );
});

test('routes: history', async (t) => {
  const sessionIds = Array.from(
    { length: 3 },
    (_item, i) => `0000000${i}-0000-4000-8000-000000000000`,
  );
  const { call } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: sessionIds.map((sessionId, i) => ({
        sessionId,
        summary: `s${i}`,
        lastModified: 10 - i,
        cwd: root,
      })),
      messages: {
        [sessionIds[0]]: [
          {
            type: 'user',
            uuid: 'u',
            message: { role: 'user', content: 'hi' },
            parent_tool_use_id: null,
          },
        ],
      },
    }),
  });

  const page = await call({ path: '/api/history?limit=2' });
  assert.equal(page.json.sessions.length, 2);
  assert.equal(page.json.hasMore, true);

  const detail = await call({ path: `/api/history/${sessionIds[0]}` });
  assert.equal(detail.json.session.title, 's0');
  assert.equal(detail.json.events[0].text, 'hi');
  assert.equal(detail.json.trimmed, false);
  assert.equal((await call({ path: `/api/history/${UUID}` })).status, 404);

  const live = await call({
    method: 'POST',
    path: '/api/sessions',
    json: { resume: sessionIds[1] },
  });
  assert.equal(live.status, 201);
  const after = await call({ path: '/api/history' });
  assert.deepEqual(
    after.json.sessions.map((/** @type {{id: string}} */ session) => session.id),
    [sessionIds[0], sessionIds[2]],
  );

  const badQueries = [
    'offset=-1',
    'offset=100001',
    'limit=0',
    'limit=101',
    'limit=abc',
    'offset=1.5',
    'extra=1',
  ];
  for (const query of badQueries) {
    assert.equal((await call({ path: `/api/history?${query}` })).status, 400, query);
  }
});

test('routes: an image of a transcript message, for a past or a live session', async (t) => {
  const sessionId = '00000000-0000-4000-8000-000000000000';
  const message = '11111111-1111-4111-8111-111111111111';
  const png = imageBytes('image/png');
  /** @param {string} mediaType @param {string} data */
  const block = (mediaType, data) => ({
    type: 'image',
    source: { type: 'base64', media_type: mediaType, data },
  });
  const { call } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: [{ sessionId, summary: 'with images', lastModified: 1, cwd: root }],
      messages: {
        [sessionId]: [
          {
            type: 'user',
            uuid: message,
            message: {
              role: 'user',
              content: [
                block('image/png', png.toString('base64')),
                { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
                block('image/png', imageBytes('image/jpeg').toString('base64')),
                block('image/png', `${png.toString('base64')}\n`),
                { type: 'text', text: 'look' },
              ],
            },
            parent_tool_use_id: null,
          },
        ],
      },
    }),
  });
  const path = (/** @type {string} */ tail) => `/api/history/${sessionId}/images/${tail}`;

  const cases = {
    'the first inline image': { tail: `${message}/0`, status: 200 },
    'bytes that do not match the type': { tail: `${message}/1`, status: 404 },
    'base64 that is not canonical': { tail: `${message}/2`, status: 404 },
    'an index past the images': { tail: `${message}/3`, status: 404 },
    'a leading zero': { tail: `${message}/00`, status: 404 },
    'an index that is not a number': { tail: `${message}/x`, status: 404 },
    'an unknown message': { tail: `${UUID}/0`, status: 404 },
  };
  for (const [name, { tail, status }] of Object.entries(cases)) {
    const response = await call({ path: path(tail) });
    assert.equal(response.status, status, name);
    if (status === 200) {
      assert.equal(response.headers['content-type'], 'image/png', name);
      assert.equal(response.headers['x-content-type-options'], 'nosniff', name);
      assert.deepEqual(response.body, png, name);
    } else {
      assert.equal(errorCode(response), 'not_found', name);
    }
  }
  assert.equal((await call({ path: `/api/history/${UUID}/images/${message}/0` })).status, 404);

  const live = await call({ method: 'POST', path: '/api/sessions', json: { resume: sessionId } });
  assert.equal(live.status, 201);
  const fromLive = await call({ path: path(`${message}/0`) });
  assert.equal(fromLive.status, 200);
  assert.deepEqual(fromLive.body, png);
});

test('routes: rename a past or a live session, with the title checked', async (t) => {
  const sessionId = '00000000-0000-4000-8000-000000000000';
  const { call, mutations, queries } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: [{ sessionId, summary: 'old name', lastModified: 1, cwd: root }],
    }),
  });
  /** @param {unknown} json @param {string} [target] */
  const rename = (json, target = sessionId) =>
    call({ method: 'POST', path: `/api/history/${target}/title`, json });
  const titleOf = async () =>
    (await call({ path: `/api/history/${sessionId}` })).json.session.title;

  /** @type {Record<string, {json: unknown, status: number, target?: string}>} */
  const refused = {
    'a blank title': { json: { title: '   ' }, status: 400 },
    'a title too long': { json: { title: 'x'.repeat(81) }, status: 400 },
    'a control character': { json: { title: 'one\ntwo' }, status: 400 },
    'a format character': { json: { title: 'one\u202etwo' }, status: 400 },
    'a title that is not text': { json: { title: 3 }, status: 400 },
    'an unknown key': { json: { title: 'x', force: true }, status: 400 },
    'an unknown session': { json: { title: 'x' }, status: 404, target: UUID },
  };
  for (const [name, { json, status, target }] of Object.entries(refused)) {
    assert.equal((await rename(json, target)).status, status, name);
  }
  assert.equal(await titleOf(), 'old name');

  const before = (await call({ path: '/api/sessions' })).json.historyRevision;
  const past = await rename({ title: `  ${'y'.repeat(78)}  ` });
  assert.equal(past.status, 200);
  assert.deepEqual(past.json, { title: 'y'.repeat(78) });
  assert.equal(await titleOf(), 'y'.repeat(78));
  assert.equal((await call({ path: '/api/sessions' })).json.historyRevision, before + 1);
  assert.deepEqual(
    mutations.map((entry) => entry.action),
    ['rename'],
  );

  const live = await call({ method: 'POST', path: '/api/sessions', json: { resume: sessionId } });
  assert.equal(live.status, 201);
  const renamed = await rename({ title: 'live name' });
  assert.equal(renamed.status, 200);
  assert.deepEqual(queries[0].calls.rename, [{ title: 'live name', sessionId }]);
  assert.equal(mutations.length, 1);
  const summary = (await call({ path: '/api/sessions' })).json.sessions[0];
  assert.equal(summary.title, 'live name');
});

test('routes: fork a past or a live session up to a message', async (t) => {
  const sessionId = '00000000-0000-4000-8000-000000000000';
  const message = '11111111-1111-4111-8111-111111111111';
  const { call, mutations } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: [{ sessionId, summary: 'source', lastModified: 1, cwd: root }],
    }),
  });
  /** @param {unknown} json @param {string} [target] */
  const fork = (json, target = sessionId) =>
    call({ method: 'POST', path: `/api/history/${target}/fork`, json });

  /** @type {Record<string, {json: unknown, status: number, target?: string}>} */
  const refused = {
    'no message': { json: {}, status: 400 },
    'a message that is not a UUID': { json: { upToMessageId: 'abc' }, status: 400 },
    'an unknown key': { json: { upToMessageId: message, title: 'x' }, status: 400 },
    'an unknown session': { json: { upToMessageId: message }, status: 404, target: UUID },
  };
  for (const [name, { json, status, target }] of Object.entries(refused)) {
    assert.equal((await fork(json, target)).status, status, name);
  }
  assert.equal(mutations.length, 0);

  const past = await fork({ upToMessageId: message });
  assert.equal(past.status, 200);
  assert.match(past.json.sessionId, /^[0-9a-f-]{36}$/);
  assert.notEqual(past.json.sessionId, sessionId);
  assert.equal((await call({ path: `/api/history/${past.json.sessionId}` })).status, 200);

  const live = await call({ method: 'POST', path: '/api/sessions', json: { resume: sessionId } });
  assert.equal(live.status, 201);
  assert.equal((await fork({ upToMessageId: message })).status, 200);
  assert.deepEqual(
    mutations.map(({ action, sessionId: source, options }) => [
      action,
      source,
      options.upToMessageId,
    ]),
    [
      ['fork', sessionId, message],
      ['fork', sessionId, message],
    ],
  );
});

test('routes: the skills of a live session', async (t) => {
  const { call, queries } = await startStaticTestApp(t);
  const created = await call({ method: 'POST', path: '/api/sessions', json: {} });
  const sessionId = created.json.session.id;
  queries[0].commands = [
    { name: 'review', description: 'Review the diff', argumentHint: '[target]' },
    { name: 'compact', description: 'Compact', argumentHint: '', builtin: true },
    { name: 'docs:fetch (MCP)', description: 'An MCP prompt', argumentHint: '' },
    { name: 'deploy', description: 'Ship\u0007 it', argumentHint: '' },
    { name: 'review', description: 'A second review', argumentHint: '' },
  ];
  const listed = await call({ path: `/api/sessions/${sessionId}/skills` });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.json, {
    skills: [
      { name: 'deploy', description: 'Ship it', argumentHint: '' },
      { name: 'review', description: 'Review the diff', argumentHint: '[target]' },
    ],
  });
  assert.equal((await call({ path: `/api/sessions/${UUID}/skills` })).status, 404);
});

test('a session created without a prompt takes a model and lists its skills before any message', async (t) => {
  const { call, queries } = await startStaticTestApp(t);
  const created = await call({ method: 'POST', path: '/api/sessions', json: {} });
  assert.equal(created.status, 201);
  const { id: sessionId, started } = created.json.session;
  assert.equal(started, false);
  await settle();

  const model = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/model`,
    json: { model: 'sonnet' },
  });
  assert.deepEqual(model.json, { model: 'sonnet' });
  assert.equal((await call({ path: `/api/sessions/${sessionId}/skills` })).status, 200);
  assert.equal(queries[0].calls.supportedCommands, 1);

  for (const json of [{ model: 'sonnet' }, { effort: 'high' }]) {
    const refused = await call({ method: 'POST', path: '/api/sessions', json });
    assert.equal(errorCode(refused), 'bad_request', JSON.stringify(json));
  }
});

test('closing a session only while nothing was sent to it spares one that got a message', async (t) => {
  const { call } = await startStaticTestApp(t);
  /** @param {string} sessionId */
  const closeUnstarted = (sessionId) =>
    call({ method: 'DELETE', path: `/api/sessions/${sessionId}?unstarted=true` });
  const sent = (await call({ method: 'POST', path: '/api/sessions', json: {} })).json.session;
  await call({ method: 'POST', path: `/api/sessions/${sent.id}/messages`, json: { text: 'hi' } });
  const refused = await closeUnstarted(sent.id);
  assert.equal(refused.status, 409);
  assert.equal(errorCode(refused), 'session_started');

  const unsent = (await call({ method: 'POST', path: '/api/sessions', json: {} })).json.session;
  assert.equal((await closeUnstarted(unsent.id)).status, 204);
  assert.deepEqual(
    (await call({ path: '/api/sessions' })).json.sessions.map(
      (/** @type {{id: string}} */ session) => session.id,
    ),
    [sent.id],
  );
});

test('restart: the live sessions are resumed with their mode and effort, unless restore is off', async (t) => {
  const sessionId = '00000000-0000-4000-8000-000000000000';
  const { app, call, config, agent, queries } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: [{ sessionId, summary: 'kept', lastModified: 1, cwd: root }],
    }),
  });
  await app.restore(true);
  assert.equal(
    (await call({ method: 'POST', path: '/api/sessions', json: { resume: sessionId } })).status,
    201,
  );
  const mode = await call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/mode`,
    json: { permissionMode: 'plan' },
  });
  assert.equal(mode.status, 200);
  await app.close();
  const file = statePaths(config.stateDir).liveList;
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [
    {
      id: sessionId,
      harness: 'claude',
      cwd: config.cwd,
      title: 'kept',
      permissionMode: 'plan',
      model: null,
      effort: 'medium',
      costUsd: null,
    },
  ]);

  await writeFile(
    file,
    JSON.stringify([
      { id: sessionId, permissionMode: 'plan', model: null, effort: 'high', costUsd: null },
      { id: UUID, permissionMode: 'default', model: null },
    ]),
  );
  /** @param {boolean} restore */
  async function restart(restore) {
    const { log, lines } = createRecordingLogger();
    const next = createApp({
      config: /** @type {any} */ (config),
      agent,
      env: {},
      version: '0.0.0-test',
      token: 'unused',
      files: new Map(),
      log,
      restoreSettleMs: 0,
    });
    await next.restore(restore);
    await next.close();
    return lines;
  }

  const restarted = await restart(true);
  assert.ok(
    restarted.some((line) => line.startsWith(`warn session ${UUID.slice(0, 8)} not restored`)),
  );
  assert.ok(restarted.includes('info restored 1 of 2 live sessions'));
  assert.equal(queries.length, 2);
  assert.equal(queries[1].options.resume, sessionId);
  assert.equal(queries[1].options.permissionMode, 'plan');
  assert.equal(queries[1].options.effort, 'high');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [
    {
      id: sessionId,
      harness: 'claude',
      cwd: config.cwd,
      title: 'kept',
      permissionMode: 'plan',
      model: null,
      effort: 'high',
      costUsd: null,
    },
  ]);

  assert.deepEqual(await restart(false), []);
  assert.equal(queries.length, 2);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), []);
});

test('restart: a stop during the restore keeps the whole list for the next start', async (t) => {
  const sessionIds = ['00000000-0000-4000-8000-000000000000', UUID];
  const { app, config, queries } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: sessionIds.map((sessionId) => ({
        sessionId,
        summary: 'kept',
        lastModified: 1,
        cwd: root,
      })),
    }),
  });
  const file = statePaths(config.stateDir).liveList;
  const entries = sessionIds.map((sessionId) => ({
    id: sessionId,
    permissionMode: 'default',
    model: null,
    costUsd: null,
  }));
  await writeFile(file, JSON.stringify(entries));
  const restoring = app.restore(true);
  await app.close();
  await restoring;
  // Closing again waits for any save the restore started after the first close
  await app.close();
  assert.equal(queries.length, 0);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), entries);
});

test('routes: archive, delete and the archived filter', async (t) => {
  const sessionIds = Array.from(
    { length: 3 },
    (_item, i) => `0000000${i}-0000-4000-8000-000000000000`,
  );
  const { call, logLines, mutations } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: sessionIds.map((sessionId, i) => ({
        sessionId,
        summary: `s${i}`,
        lastModified: 10 - i,
        cwd: root,
      })),
    }),
  });
  /** @param {string} query */
  const listed = async (query) =>
    (await call({ path: `/api/history${query}` })).json.sessions.map(
      (/** @type {{id: string}} */ session) => session.id,
    );
  const revision = async () => (await call({ path: '/api/sessions' })).json.historyRevision;
  assert.equal(await revision(), 0);

  const archive = await call({
    method: 'POST',
    path: `/api/history/${sessionIds[1]}/archive`,
    json: { archived: true },
  });
  assert.equal(archive.status, 200);
  assert.deepEqual(archive.json, {});
  assert.deepEqual(await listed(''), [sessionIds[0], sessionIds[2]]);
  assert.deepEqual(await listed('?archived=exclude'), [sessionIds[0], sessionIds[2]]);
  assert.deepEqual(await listed('?archived=only'), [sessionIds[1]]);
  assert.deepEqual(await listed('?archived=include'), sessionIds);
  assert.equal(await revision(), 1);

  const detail = await call({ path: `/api/history/${sessionIds[1]}` });
  assert.equal(detail.json.session.archived, true);
  await call({
    method: 'POST',
    path: `/api/history/${sessionIds[1]}/archive`,
    json: { archived: false },
  });
  assert.deepEqual(await listed(''), sessionIds);
  assert.equal(await revision(), 2);

  const removed = await call({ method: 'DELETE', path: `/api/history/${sessionIds[2]}` });
  assert.equal(removed.status, 204);
  assert.equal(removed.text, '');
  assert.deepEqual(await listed('?archived=include'), [sessionIds[0], sessionIds[1]]);
  assert.equal(await revision(), 3);
  assert.deepEqual(
    mutations.map(({ action }) => action),
    ['archive', 'unarchive', 'delete'],
  );
  assert.deepEqual(
    logLines.filter((line) => line.includes('history')),
    [
      'info history archive: 1 session',
      'info history unarchive: 1 session',
      'info history delete: 1 session',
    ],
  );

  /** @type {[string, string, object?][]} */
  const refused = [
    ['DELETE', `/api/history/${sessionIds[2]}`, undefined],
    ['DELETE', `/api/history/${UUID}`, undefined],
    ['POST', `/api/history/${UUID}/archive`, { archived: true }],
  ];
  for (const [method, path, json] of refused) {
    const response = await call({ method, path, json });
    assert.equal(response.status, 404, `${method} ${path}`);
    assert.equal(errorCode(response), 'not_found', `${method} ${path}`);
  }
  assert.equal(await revision(), 3);

  const live = await call({
    method: 'POST',
    path: '/api/sessions',
    json: { resume: sessionIds[1] },
  });
  assert.equal(live.status, 201);
  /** @type {[string, string, object?][]} */
  const conflicts = [
    ['DELETE', `/api/history/${sessionIds[1]}`, undefined],
    ['POST', `/api/history/${sessionIds[1]}/archive`, { archived: true }],
  ];
  for (const [method, path, json] of conflicts) {
    const response = await call({ method, path, json });
    assert.equal(response.status, 409, `${method} ${path}`);
    assert.equal(errorCode(response), 'session_live', `${method} ${path}`);
  }
  assert.equal(mutations.length, 3);
  assert.equal(await revision(), 3);
});

test('routes: a recently changed past session needs force to be archived or deleted', async (t) => {
  const now = 1_000_000_000;
  const ids = Array.from({ length: 3 }, (_item, i) => `1000000${i}-0000-4000-8000-000000000000`);
  const { call, mutations } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: ids.map((sessionId) => ({
        sessionId,
        summary: sessionId.slice(0, 8),
        lastModified: now - 1_000,
        cwd: root,
      })),
    }),
    app: { now: () => now },
  });
  const archive = (/** @type {string} */ sessionId, /** @type {object} */ json) =>
    call({ method: 'POST', path: `/api/history/${sessionId}/archive`, json });
  const remove = (/** @type {string} */ sessionId, query = '') =>
    call({ method: 'DELETE', path: `/api/history/${sessionId}${query}` });

  const refused = {
    'delete without force': { send: () => remove(ids[0]), status: 409, code: 'recently_active' },
    'archive without force': {
      send: () => archive(ids[0], { archived: true }),
      status: 409,
      code: 'recently_active',
    },
    'archive with force false': {
      send: () => archive(ids[0], { archived: true, force: false }),
      status: 409,
      code: 'recently_active',
    },
    'delete with force=false': {
      send: () => remove(ids[0], '?force=false'),
      status: 400,
      code: 'bad_request',
    },
    'delete with force=1': {
      send: () => remove(ids[0], '?force=1'),
      status: 400,
      code: 'bad_request',
    },
    'delete with an unknown parameter': {
      send: () => remove(ids[0], '?force=true&extra=1'),
      status: 400,
      code: 'bad_request',
    },
    'archive with a force that is not a boolean': {
      send: () => archive(ids[0], { archived: true, force: 'yes' }),
      status: 400,
      code: 'bad_request',
    },
  };
  for (const [name, { send, status, code }] of Object.entries(refused)) {
    const response = await send();
    assert.equal(response.status, status, name);
    assert.equal(errorCode(response), code, name);
  }
  assert.deepEqual(mutations, []);

  assert.equal((await archive(ids[0], { archived: true, force: true })).status, 200);
  assert.equal((await archive(ids[0], { archived: false })).status, 200);
  assert.equal((await remove(ids[1], '?force=true')).status, 204);
  assert.deepEqual(
    mutations.map(({ action }) => action),
    ['archive', 'unarchive', 'delete'],
  );

  const live = await call({ method: 'POST', path: '/api/sessions', json: { resume: ids[2] } });
  assert.equal(live.status, 201);
  const conflicts = {
    'delete with force': () => remove(ids[2], '?force=true'),
    'archive with force': () => archive(ids[2], { archived: true, force: true }),
  };
  for (const [name, send] of Object.entries(conflicts)) {
    const response = await send();
    assert.equal(response.status, 409, name);
    assert.equal(errorCode(response), 'session_live', name);
  }
  assert.equal(mutations.length, 3);
});

test('routes: cleanup', async (t) => {
  const ids = Array.from({ length: 4 }, (_item, i) => `0000000${i}-0000-4000-8000-000000000000`);
  const { call, mutations, dir } = await startStaticTestApp(t, {
    agentOptions: (root) => ({
      past: ids.map((sessionId, i) => ({
        sessionId,
        summary: `s${i}`,
        lastModified: 10 - i,
        cwd: root,
        archived: i === 3,
      })),
    }),
  });
  const cleanup = (/** @type {object} */ json) =>
    call({ method: 'POST', path: '/api/history/cleanup', json });

  const dry = await cleanup({ action: 'archive', olderThanDays: 7, dryRun: true });
  assert.equal(dry.status, 200);
  assert.deepEqual(dry.json, { count: 3, ids: ids.slice(0, 3) });
  assert.equal(mutations.length, 0);

  const scoped = await cleanup({ action: 'archive', olderThanDays: 7, cwd: dir, dryRun: true });
  assert.equal(scoped.json.count, 3);

  const archived = await cleanup({ action: 'archive', olderThanDays: 7 });
  assert.deepEqual(archived.json, { count: 3, ids: ids.slice(0, 3) });
  assert.equal((await call({ path: '/api/sessions' })).json.historyRevision, 1);

  const none = await cleanup({ action: 'archive', olderThanDays: 7 });
  assert.deepEqual(none.json, { count: 0, ids: [] });
  assert.equal((await call({ path: '/api/sessions' })).json.historyRevision, 1);

  const deleted = await cleanup({ action: 'delete', olderThanDays: 7, includeArchived: true });
  assert.equal(deleted.json.count, 4);
  assert.equal((await call({ path: '/api/history?archived=include' })).json.sessions.length, 0);

  const outside = await cleanup({
    action: 'delete',
    olderThanDays: 7,
    cwd: '/definitely/not/here',
  });
  assert.equal(outside.status, 400);
  assert.equal(errorCode(outside), 'bad_request');
});

test('routes: cleanup and archive validate their input', async (t) => {
  const { call, mutations } = await startStaticTestApp(t);
  const valid = { action: 'archive', olderThanDays: 1 };
  /** @type {Record<string, unknown>} */
  const badCleanups = {
    'no body': undefined,
    'a list': [],
    'no action': { olderThanDays: 1 },
    'an unknown action': { ...valid, action: 'purge' },
    'no age': { action: 'archive' },
    'a negative age': { ...valid, olderThanDays: -1 },
    'an age over ten years': { ...valid, olderThanDays: 3651 },
    'a fractional age': { ...valid, olderThanDays: 1.5 },
    'an age as text': { ...valid, olderThanDays: '7' },
    'a null age': { ...valid, olderThanDays: null },
    'a relative cwd': { ...valid, cwd: 'relative' },
    'a number as cwd': { ...valid, cwd: 5 },
    'includeArchived as text': { ...valid, includeArchived: 'yes' },
    'dryRun as a number': { ...valid, dryRun: 1 },
    'an unknown field': { ...valid, force: true },
  };
  for (const [name, json] of Object.entries(badCleanups)) {
    const response = await call({ method: 'POST', path: '/api/history/cleanup', json });
    assert.equal(response.status, 400, name);
    assert.equal(errorCode(response), 'bad_request', name);
  }
  for (const olderThanDays of [0, 3650]) {
    const response = await call({
      method: 'POST',
      path: '/api/history/cleanup',
      json: { ...valid, olderThanDays },
    });
    assert.equal(response.status, 200, String(olderThanDays));
  }

  /** @type {Record<string, unknown>} */
  const badArchives = {
    'no body': undefined,
    'no field': {},
    text: { archived: 'true' },
    'a number': { archived: 1 },
    'an unknown field': { archived: true, extra: 1 },
  };
  for (const [name, json] of Object.entries(badArchives)) {
    const response = await call({ method: 'POST', path: `/api/history/${UUID}/archive`, json });
    assert.equal(response.status, 400, name);
  }
  for (const query of ['archived=all', 'archived=', 'archived=ONLY']) {
    assert.equal((await call({ path: `/api/history?${query}` })).status, 400, query);
  }
  assert.equal(
    (
      await call({
        method: 'POST',
        path: '/api/history/not-a-uuid/archive',
        json: { archived: true },
      })
    ).status,
    404,
  );
  assert.equal(mutations.length, 0);
});

test('a stream without a session says hello and lists the sessions, nothing more', async (t) => {
  const { open, createSession } = await startStaticTestApp(t);
  const stream = await open();
  const frames = await stream.take(3);
  assert.deepEqual(frames[0], { retry: '2000' });
  assert.equal(frames[1].event, 'hello');
  assert.deepEqual(
    { ...frames[1].data, bootId: typeof frames[1].data.bootId },
    { protocol: 1, version: '0.0.0-test', bootId: 'string', heartbeatMs: 15_000 },
  );
  assert.deepEqual(frames[2].data.sessions, []);
  await settle();
  assert.deepEqual(stream.pending(), []);
  const created = await createSession();
  assert.deepEqual(
    (await stream.nextEvent('sessions')).data.sessions.map((/** @type {any} */ row) => row.id),
    [created.id],
  );
});
