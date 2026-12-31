import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ApiError, createApi, explain } from '../../src/web/js/net/api.js';
import { asFetch, createFakeTimers } from './helpers/fake-net.js';

/** @typedef {{url: string, method: string, headers: Record<string, string>, body: string|undefined}} Call */
/** @typedef {ReturnType<typeof createApi>} Api */

/**
 * @param {Response|Error} reply
 */
function setup(reply) {
  /** @type {Call[]} */
  const calls = [];
  const api = createApi({
    fetch: asFetch(async (url, init) => {
      calls.push({
        url,
        method: String(init.method),
        headers: /** @type {Record<string, string>} */ (init.headers),
        body: /** @type {string|undefined} */ (init.body),
      });
      if (reply instanceof Error) {
        throw reply;
      }
      return reply;
    }),
    getToken: () => 'secret-token',
    timers: createFakeTimers().timers,
  });
  return { api, calls };
}

/**
 * @param {unknown} body
 * @param {number} [status]
 */
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('createApi', () => {
  it('sends the bearer token and no body on GET', async () => {
    const { api, calls } = setup(json({ version: '1' }));
    assert.deepEqual(await api.info(), { version: '1' });
    assert.equal(calls[0].url, '/api/info');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].headers.Authorization, 'Bearer secret-token');
    assert.equal(calls[0].headers['Content-Type'], undefined);
    assert.equal(calls[0].body, undefined);
  });

  /** @type {Record<string, {call: (api: Api) => Promise<unknown>, method: string, url: string, body?: unknown}>} */
  const requests = {
    createSession: {
      call: (api) => api.createSession({ prompt: 'hi' }),
      method: 'POST',
      url: '/api/sessions',
      body: { prompt: 'hi' },
    },
    send: {
      call: (api) => api.send('abc', 'hello'),
      method: 'POST',
      url: '/api/sessions/abc/messages',
      body: { text: 'hello' },
    },
    sendNow: {
      call: (api) => api.sendNow('abc', 'm1'),
      method: 'POST',
      url: '/api/sessions/abc/messages/m1/send-now',
      body: {},
    },
    interrupt: {
      call: (api) => api.interrupt('abc'),
      method: 'POST',
      url: '/api/sessions/abc/interrupt',
      body: {},
    },
    setMode: {
      call: (api) => api.setMode('abc', 'plan'),
      method: 'POST',
      url: '/api/sessions/abc/mode',
      body: { permissionMode: 'plan' },
    },
    setModel: {
      call: (api) => api.setModel('abc', 'sonnet'),
      method: 'POST',
      url: '/api/sessions/abc/model',
      body: { model: 'sonnet' },
    },
    setEffort: {
      call: (api) => api.setEffort('abc', 'xhigh'),
      method: 'POST',
      url: '/api/sessions/abc/effort',
      body: { effort: 'xhigh' },
    },
    decide: {
      call: (api) => api.decide('abc', 'r1', { decision: 'deny' }),
      method: 'POST',
      url: '/api/sessions/abc/permissions/r1',
      body: { decision: 'deny' },
    },
    'send with images': {
      call: (api) => api.send('abc', 'look', [{ mediaType: 'image/png', data: 'QUJD' }]),
      method: 'POST',
      url: '/api/sessions/abc/messages',
      body: { text: 'look', images: [{ mediaType: 'image/png', data: 'QUJD' }] },
    },
    'send with a file and an image puts each kind in its own key': {
      call: (api) =>
        api.send('abc', 'why', [
          { name: 'a.json', text: '{}' },
          { mediaType: 'image/png', data: 'QUJD' },
        ]),
      method: 'POST',
      url: '/api/sessions/abc/messages',
      body: {
        text: 'why',
        images: [{ mediaType: 'image/png', data: 'QUJD' }],
        files: [{ name: 'a.json', text: '{}' }],
      },
    },
    'send without images omits the key': {
      call: (api) => api.send('abc', 'hi', []),
      method: 'POST',
      url: '/api/sessions/abc/messages',
      body: { text: 'hi' },
    },
    'create with a directory and images': {
      call: (api) =>
        api.createSession({
          cwd: '/work/app',
          prompt: '',
          images: [{ mediaType: 'image/webp', data: 'QUJD' }],
        }),
      method: 'POST',
      url: '/api/sessions',
      body: { cwd: '/work/app', prompt: '', images: [{ mediaType: 'image/webp', data: 'QUJD' }] },
    },
    history: {
      call: (api) => api.history(50, 25),
      method: 'GET',
      url: '/api/history?offset=50&limit=25',
    },
    'history of one project': {
      call: (api) => api.history(0, 1, '/work/my app&x'),
      method: 'GET',
      url: '/api/history?offset=0&limit=1&cwd=%2Fwork%2Fmy%20app%26x',
    },
    'history with archived sessions': {
      call: (api) => api.history(0, 50, null, 'include'),
      method: 'GET',
      url: '/api/history?offset=0&limit=50&archived=include',
    },
    'history of one project with archived sessions only': {
      call: (api) => api.history(0, 50, '/work/a', 'only'),
      method: 'GET',
      url: '/api/history?offset=0&limit=50&cwd=%2Fwork%2Fa&archived=only',
    },
    historyOf: { call: (api) => api.historyOf('abc'), method: 'GET', url: '/api/history/abc' },
    image: {
      call: (api) => api.image('a/b', 'u1', 2),
      method: 'GET',
      url: '/api/history/a%2Fb/images/u1/2',
    },
    renameSession: {
      call: (api) => api.renameSession('a/b', 'New name'),
      method: 'POST',
      url: '/api/history/a%2Fb/title',
      body: { title: 'New name' },
    },
    skills: {
      call: (api) => api.skills('a/b'),
      method: 'GET',
      url: '/api/sessions/a%2Fb/skills',
    },
    archiveSession: {
      call: (api) => api.archiveSession('a/b', true),
      method: 'POST',
      url: '/api/history/a%2Fb/archive',
      body: { archived: true },
    },
    unarchiveSession: {
      call: (api) => api.archiveSession('abc', false),
      method: 'POST',
      url: '/api/history/abc/archive',
      body: { archived: false },
    },
    deleteSession: {
      call: (api) => api.deleteSession('abc'),
      method: 'DELETE',
      url: '/api/history/abc',
    },
    cleanup: {
      call: (api) => api.cleanup({ action: 'archive', olderThanDays: 7, dryRun: true }),
      method: 'POST',
      url: '/api/history/cleanup',
      body: { action: 'archive', olderThanDays: 7, dryRun: true },
    },
    login: {
      call: (api) => api.login('one-time-code'),
      method: 'POST',
      url: '/api/login',
      body: { code: 'one-time-code' },
    },
    'archive anyway': {
      call: (api) => api.archiveSession('abc', true, true),
      method: 'POST',
      url: '/api/history/abc/archive',
      body: { archived: true, force: true },
    },
    'delete anyway': {
      call: (api) => api.deleteSession('abc', true),
      method: 'DELETE',
      url: '/api/history/abc?force=true',
    },
    closeUnstarted: {
      call: (api) => api.closeUnstarted('abc'),
      method: 'DELETE',
      url: '/api/sessions/abc?unstarted=true',
    },
    reconnectMcp: {
      call: (api) => api.reconnectMcp('abc', 'my server/1'),
      method: 'POST',
      url: '/api/sessions/abc/mcp/my%20server%2F1/reconnect',
      body: {},
    },
    setMcpEnabled: {
      call: (api) => api.setMcpEnabled('abc', 'docs', false),
      method: 'POST',
      url: '/api/sessions/abc/mcp/docs/enabled',
      body: { enabled: false },
    },
    startMcpAuth: {
      call: (api) => api.startMcpAuth('abc', 'docs'),
      method: 'POST',
      url: '/api/sessions/abc/mcp/docs/auth',
      body: {},
    },
    completeMcpAuth: {
      call: (api) => api.completeMcpAuth('abc', 'docs', 'http://localhost:1/cb?code=x'),
      method: 'POST',
      url: '/api/sessions/abc/mcp/docs/auth/callback',
      body: { url: 'http://localhost:1/cb?code=x' },
    },
    signOutMcp: {
      call: (api) => api.signOutMcp('abc', 'my server/1'),
      method: 'DELETE',
      url: '/api/sessions/abc/mcp/my%20server%2F1/auth',
    },
  };

  for (const [name, { call, method, url, body }] of Object.entries(requests)) {
    it(`${name} uses ${method} ${url}`, async () => {
      const { api, calls } = setup(json({}));
      await call(api);
      assert.equal(calls[0].url, url);
      assert.equal(calls[0].method, method);
      if (body === undefined) {
        assert.equal(calls[0].body, undefined);
      } else {
        assert.equal(calls[0].headers['Content-Type'], 'application/json');
        assert.deepEqual(JSON.parse(String(calls[0].body)), body);
      }
    });
  }

  it('answers an image as a blob, and its errors as ApiError', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const served = setup(
      new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    const blob = await served.api.image('s1', 'u1', 0);
    assert.equal(blob.type, 'image/png');
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);

    const missing = setup(json({ error: { code: 'not_found', message: 'No such image' } }, 404));
    await assert.rejects(missing.api.image('s1', 'u1', 0), {
      name: 'ApiError',
      status: 404,
      code: 'not_found',
      message: 'No such image',
    });
  });

  it('encodes ids in the path', async () => {
    const { api, calls } = setup(json({}));
    await api.send('a/b', 'x');
    assert.equal(calls[0].url, '/api/sessions/a%2Fb/messages');
  });

  it('rejects a successful answer that is not JSON', async () => {
    const { api } = setup(new Response('<html>proxy</html>', { status: 200 }));
    await assert.rejects(
      api.info(),
      (err) => err instanceof ApiError && err.status === 200 && err.code === 'bad_response',
    );
  });

  it('returns null for 204', async () => {
    const { api, calls } = setup(new Response(null, { status: 204 }));
    assert.equal(await api.close('abc'), null);
    assert.equal(calls[0].method, 'DELETE');
  });

  /** @type {Record<string, {reply: Response, status: number, code: string, message: string}>} */
  const failures = {
    'error body': {
      reply: json({ error: { code: 'not_live', message: 'Session failed' } }, 409),
      status: 409,
      code: 'not_live',
      message: 'Session failed',
    },
    'non json body': {
      reply: new Response('<html>', { status: 502 }),
      status: 502,
      code: 'http_error',
      message: 'Request failed (502)',
    },
    'malformed error body': {
      reply: json({ nope: true }, 500),
      status: 500,
      code: 'http_error',
      message: 'Request failed (500)',
    },
  };
  for (const [name, { reply, status, code, message }] of Object.entries(failures)) {
    it(`maps ${name} to ApiError`, async () => {
      const { api } = setup(reply);
      await assert.rejects(api.info(), (err) => {
        assert.ok(err instanceof ApiError);
        assert.deepEqual([err.status, err.code, err.message], [status, code, message]);
        return true;
      });
    });
  }

  it('maps a network failure to status 0', async () => {
    const { api } = setup(new TypeError('offline'));
    await assert.rejects(
      api.info(),
      (err) => err instanceof ApiError && err.status === 0 && err.code === 'network',
    );
  });

  it('sends no credentials with the login call', async () => {
    const { api, calls } = setup(json({ token: 'long-lived' }));
    assert.deepEqual(await api.login('one-time-code'), { token: 'long-lived' });
    assert.equal(calls[0].headers.Authorization, undefined);
  });

  describe('when the server refuses the token', () => {
    it('tells the owner of the session once per refused call', async () => {
      let refused = 0;
      const api = createApi({
        fetch: asFetch(async () => json({ error: { code: 'unauthorized', message: 'no' } }, 401)),
        timers: createFakeTimers().timers,
        getToken: () => 'stale',
        onUnauthorized: () => {
          refused += 1;
        },
      });
      await assert.rejects(api.info(), (err) => err instanceof ApiError && err.status === 401);
      assert.equal(refused, 1);
    });

    it('does not sign anyone out when a login code is refused', async () => {
      let refused = 0;
      const api = createApi({
        fetch: asFetch(async () => json({ error: { code: 'invalid_code', message: 'no' } }, 401)),
        getToken: () => null,
        timers: createFakeTimers().timers,
        onUnauthorized: () => {
          refused += 1;
        },
      });
      await assert.rejects(
        api.login('used'),
        (err) => err instanceof ApiError && err.code === 'invalid_code',
      );
      assert.equal(refused, 0);
    });
  });

  describe('timeout', () => {
    it('gives up on a request the server never answers', async () => {
      const fake = createFakeTimers();
      const api = createApi({
        fetch: asFetch(
          (_url, init) =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError')),
              );
            }),
        ),
        getToken: () => 'secret-token',
        timers: fake.timers,
        timeoutMs: 5000,
      });
      const outcome = assert.rejects(
        api.send('abc', 'hello'),
        (err) => err instanceof ApiError && err.status === 0 && err.code === 'timeout',
      );
      assert.equal(
        fake.fire((millis) => millis === 5000),
        5000,
      );
      await outcome;
    });

    it('does not cut off an answer that arrives in time', async () => {
      const fake = createFakeTimers();
      const api = createApi({
        fetch: asFetch(async () => json({ ok: true })),
        getToken: () => 'secret-token',
        timers: fake.timers,
      });
      assert.deepEqual(await api.info(), { ok: true });
      assert.equal(fake.pending().length, 0);
    });
  });
});

describe('explain', () => {
  it('shows the message of an api error and hides anything else', () => {
    assert.equal(explain(new ApiError(409, 'not_live', 'Session failed')), 'Session failed');
    assert.equal(explain(new TypeError('secret detail')), 'Something went wrong');
  });
});

describe('request timeouts', () => {
  const SHORT_MS = 10;
  const UPLOAD_MS = 1000;
  const image = /** @type {any} */ ({ mediaType: 'image/png', data: 'AAAA' });

  /** @type {Record<string, [(api: Api) => Promise<unknown>, number]>} */
  const cases = {
    'a plain message gets the short limit': [(api) => api.send('s1', 'hi'), SHORT_MS],
    'a message with attachments gets the upload limit': [
      (api) => api.send('s1', 'hi', [image]),
      UPLOAD_MS,
    ],
    'a new session with attachments gets the upload limit': [
      (api) => api.createSession({ prompt: 'x', images: [image] }),
      UPLOAD_MS,
    ],
    'a new session without attachments gets the short limit': [
      (api) => api.createSession({ prompt: 'x' }),
      SHORT_MS,
    ],
  };
  for (const [name, [call, want]] of Object.entries(cases)) {
    it(name, async () => {
      const fake = createFakeTimers();
      /** @type {number[]} */
      const limits = [];
      const api = createApi({
        fetch: asFetch(async () => {
          limits.push(...fake.pending().map(([, timer]) => timer.millis));
          return json({ uuid: 'u' });
        }),
        getToken: () => 'tok',
        timers: fake.timers,
        timeoutMs: SHORT_MS,
        uploadTimeoutMs: UPLOAD_MS,
      });
      await call(api);
      assert.deepEqual(limits, [want]);
    });
  }
});
