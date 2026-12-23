import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import {
  MAX_MCP_SERVERS,
  MCP_ERROR_MAX_CHARS,
  MCP_NAME_MAX_CHARS,
  MCP_POLL_MS,
  MCP_RECONNECT_MIN_INTERVAL_MS,
  MCP_SOURCE_MAX_CHARS,
  ROUTE_TEXT_PARAM_MAX_CHARS,
} from '../../src/server/constants.js';
import { createMcpPanel } from '../../src/server/mcp.js';
import { startTestApp } from '../helpers/app.js';
import { settle, waitFor } from '../helpers/wait.js';

const UNKNOWN_SESSION = '33333333-3333-4333-8333-333333333333';
const VIEW_KEYS = [
  'error',
  'name',
  'signIn',
  'signOut',
  'source',
  'status',
  'toolCount',
  'transport',
];

/**
 * @param {import('node:test').TestContext} t
 * @param {{setup?: (mcp: import('../helpers/fake-agent.js').FakeAgent['mcp']) => void, now?: () => number}} [options]
 */
async function start(t, { setup, now } = {}) {
  const app = await startTestApp(t, { now });
  setup?.(app.mcp);
  const session = await app.createSession();
  const path = (/** @type {string} */ suffix = '') => `/api/sessions/${session.id}/mcp${suffix}`;
  const action = (/** @type {string} */ name, /** @type {string} */ suffix, json = {}) =>
    app.call({ method: 'POST', path: path(`/${encodeURIComponent(name)}${suffix}`), json });
  const list = async () => (await app.call({ path: path() })).json.servers;
  return { ...app, session, path, action, list };
}

/** @param {{json: any}} response */
const errorCode = (response) => response.json.error.code;

/** @param {number} count */
const named = (count) =>
  Array.from({ length: count }, (_item, i) => ({
    name: `srv-${String(i).padStart(3, '0')}`,
    status: 'connected',
  }));

test('an unknown status becomes pending and the known ones are kept', async (t) => {
  const { mcp, list } = await start(t);
  const cases = {
    connected: 'connected',
    failed: 'failed',
    'needs-auth': 'needs-auth',
    pending: 'pending',
    disabled: 'disabled',
    exploding: 'pending',
    CONNECTED: 'pending',
    '': 'pending',
  };
  mcp.servers = Object.keys(cases).map((status, i) => ({ name: `srv-${i}`, status }));
  mcp.servers.push({ name: 'no-status' }, { name: 'numeric', status: 42 });
  const servers = await list();
  assert.deepEqual(
    servers.map((/** @type {any} */ server) => server.status),
    [...Object.values(cases), 'pending', 'pending'],
  );
});

test('names are cleaned of control and bidi characters, clamped and never blank', async (t) => {
  const { mcp, list } = await start(t);
  const cases = {
    plain: { raw: 'github', shown: 'github' },
    'a control character': { raw: 'ring\u0007bell', shown: 'ring bell' },
    'a bidi override': { raw: 'gi\u202Ethub', shown: 'gi thub' },
    'a zero width space': { raw: 'git\u200Bhub', shown: 'git hub' },
    'line breaks and tabs': { raw: 'a\n\tb\r\nc', shown: 'a b c' },
    padding: { raw: '  pad  ', shown: 'pad' },
    'too long': { raw: 'n'.repeat(500), shown: `${'n'.repeat(MCP_NAME_MAX_CHARS - 1)}…` },
    'too long in code points': {
      raw: '😀'.repeat(150),
      shown: `${'😀'.repeat(MCP_NAME_MAX_CHARS - 1)}…`,
    },
    'exactly at the limit': {
      raw: 'm'.repeat(MCP_NAME_MAX_CHARS),
      shown: 'm'.repeat(MCP_NAME_MAX_CHARS),
    },
    'only unprintable characters': { raw: '\u0007\u202E\u200B', shown: null },
    blank: { raw: '   ', shown: null },
    empty: { raw: '', shown: null },
  };
  mcp.servers = Object.values(cases).map(({ raw }) => ({ name: raw, status: 'connected' }));
  const shown = (await list()).map((/** @type {any} */ server) => server.name);
  assert.deepEqual(
    shown,
    Object.values(cases).flatMap(({ shown: name }) => (name === null ? [] : [name])),
  );
});

test('the source is the source or else the scope, cleaned and clamped', async (t) => {
  const { mcp, list } = await start(t);
  const cases = {
    'a source': { fields: { source: 'user' }, expected: 'user' },
    'a scope when there is no source': { fields: { scope: 'project' }, expected: 'project' },
    'the source over the scope': {
      fields: { source: 'plugin', scope: 'user' },
      expected: 'plugin',
    },
    'unprintable characters': { fields: { source: 'a\u0007b\u202Ec' }, expected: 'a b c' },
    'too long': {
      fields: { source: 's'.repeat(100) },
      expected: `${'s'.repeat(MCP_SOURCE_MAX_CHARS - 1)}…`,
    },
    'neither of them': { fields: {}, expected: undefined },
    'an empty source': { fields: { source: '', scope: 'local' }, expected: undefined },
  };
  mcp.servers = Object.values(cases).map(({ fields }, i) => ({
    name: `srv-${i}`,
    status: 'connected',
    ...fields,
  }));
  const servers = await list();
  assert.deepEqual(
    servers.map((/** @type {any} */ server) => server.source),
    Object.values(cases).map(({ expected }) => expected),
  );
});

test('the error is shown only for a failed server, cleaned, redacted and clamped', async (t) => {
  const { mcp, list, token } = await start(t);
  const cases = {
    plain: { status: 'failed', error: 'connection refused', expected: 'connection refused' },
    'not failed': { status: 'connected', error: 'stale error', expected: undefined },
    'needs auth': { status: 'needs-auth', error: 'login first', expected: undefined },
    pending: { status: 'pending', error: 'still starting', expected: undefined },
    'no error': { status: 'failed', error: undefined, expected: undefined },
    'an empty error': { status: 'failed', error: '', expected: undefined },
    'only unprintable characters': { status: 'failed', error: '\u0007\u202E', expected: undefined },
    'control and bidi characters': {
      status: 'failed',
      error: 'line1\nline2\u202E\u0007 end',
      expected: 'line1 line2 end',
    },
    'too long': {
      status: 'failed',
      error: 'e'.repeat(1_000),
      expected: `${'e'.repeat(MCP_ERROR_MAX_CHARS - 1)}…`,
    },
    'credentials in a URL': {
      status: 'failed',
      error: 'cannot reach https://alice:hunter2@mcp.example.com/sse',
      expected: 'cannot reach https://[redacted]@mcp.example.com/sse',
    },
    'a user name in a URL': {
      status: 'failed',
      error: 'cannot reach postgres://alice@db.example.com:5432/x',
      expected: 'cannot reach postgres://[redacted]@db.example.com:5432/x',
    },
    'two URLs with credentials': {
      status: 'failed',
      error: 'http://a:b@one.example.com and wss://c:d@two.example.com',
      expected: 'http://[redacted]@one.example.com and wss://[redacted]@two.example.com',
    },
    'a bearer token': {
      status: 'failed',
      error: 'denied: Bearer abcdefghijklmnop12345',
      expected: 'denied: [redacted]',
    },
    'an Anthropic key': {
      status: 'failed',
      error: 'bad key sk-ant-abcdefghij1234',
      expected: 'bad key [redacted]',
    },
    'a GitHub token': {
      status: 'failed',
      error: `rejected ghp_${'a'.repeat(30)}`,
      expected: 'rejected [redacted]',
    },
    'an AWS key': {
      status: 'failed',
      error: 'using AKIAABCDEFGHIJKLMNOP now',
      expected: 'using [redacted] now',
    },
    'the access token of this server': {
      status: 'failed',
      error: `token ${token} rejected`,
      expected: 'token [redacted] rejected',
    },
  };
  mcp.servers = Object.values(cases).map(({ status, error }, i) => ({
    name: `srv-${i}`,
    status,
    error,
  }));
  const servers = await list();
  assert.deepEqual(
    servers.map((/** @type {any} */ server) => server.error),
    Object.values(cases).map(({ expected }) => expected),
  );
});

test('the view never shows configuration, headers, environment or tool descriptions', async (t) => {
  const { mcp, call, path, open, session } = await start(t);
  const secrets = [
    'URLSECRET',
    'HEADERSECRET',
    'ENVSECRET',
    'ARGSECRET',
    'TOOLDESCSECRET',
    'INFOSECRET',
    'INSTRUCTIONSECRET',
    'secret-command',
    'mcp.example.com',
  ];
  mcp.servers = [
    {
      name: 'remote',
      status: 'connected',
      scope: 'user',
      config: {
        type: 'http',
        url: 'https://mcp.example.com/path?api_key=URLSECRET',
        headers: { Authorization: 'Bearer HEADERSECRET1234567890' },
      },
      tools: [{ name: 'lookup', description: 'TOOLDESCSECRET', annotations: { readOnly: true } }],
      serverInfo: { name: 'INFOSECRET', version: '1' },
      instructions: 'INSTRUCTIONSECRET',
    },
    {
      name: 'local',
      status: 'failed',
      error: 'spawn failed',
      config: {
        type: 'stdio',
        command: 'secret-command',
        args: ['--key', 'ARGSECRET'],
        env: { API_KEY: 'ENVSECRET' },
      },
    },
  ];
  const stream = await open({ path: `/api/stream?session=${session.id}` });
  await stream.nextEvent('mcp');
  const pushed = await stream.nextEvent('mcp');
  const fetched = await call({ path: path() });
  for (const [name, text] of Object.entries({
    http: fetched.text,
    stream: JSON.stringify(pushed.data),
  })) {
    for (const secret of secrets) {
      assert.equal(text.includes(secret), false, `${name} shows ${secret}`);
    }
  }
  for (const server of [...fetched.json.servers, ...pushed.data.servers]) {
    assert.deepEqual(
      Object.keys(server).filter((key) => !VIEW_KEYS.includes(key)),
      [],
    );
  }
  assert.deepEqual(fetched.json.servers, [
    {
      name: 'remote',
      status: 'connected',
      source: 'user',
      toolCount: 1,
      transport: 'http',
      signOut: true,
    },
    { name: 'local', status: 'failed', toolCount: 0, error: 'spawn failed', transport: 'stdio' },
  ]);
});

test('the transport follows the configuration, and the tool count the tool list', async (t) => {
  const { mcp, list } = await start(t);
  const cases = {
    'no configuration': { config: undefined, tools: undefined, transport: undefined, toolCount: 0 },
    'an empty configuration': { config: {}, tools: [], transport: 'stdio', toolCount: 0 },
    stdio: { config: { type: 'stdio' }, tools: [{}], transport: 'stdio', toolCount: 1 },
    sse: { config: { type: 'sse' }, tools: [{}, {}], transport: 'sse', toolCount: 2 },
    http: { config: { type: 'http' }, tools: [{}, {}, {}], transport: 'http', toolCount: 3 },
    sdk: { config: { type: 'sdk' }, tools: undefined, transport: 'other', toolCount: 0 },
    proxy: {
      config: { type: 'claudeai-proxy' },
      tools: undefined,
      transport: 'other',
      toolCount: 0,
    },
    unknown: { config: { type: 'ws' }, tools: undefined, transport: 'other', toolCount: 0 },
  };
  mcp.servers = Object.values(cases).map(({ config, tools }, i) => ({
    name: `srv-${i}`,
    status: 'connected',
    config,
    tools,
  }));
  const servers = await list();
  assert.deepEqual(
    servers.map((/** @type {any} */ server) => [server.transport, server.toolCount]),
    Object.values(cases).map(({ transport, toolCount }) => [transport, toolCount]),
  );
  assert.equal('transport' in servers[0], false);
});

test('names that collapse to the same text show once, and the first one is the one acted on', async (t) => {
  const { mcp, list, action } = await start(t);
  mcp.servers = [
    { name: 'x\u0007y', status: 'failed' },
    { name: 'x y', status: 'connected' },
    { name: 'x\u202Ey', status: 'pending' },
    { name: 'other', status: 'connected' },
  ];
  assert.deepEqual(
    (await list()).map((/** @type {any} */ server) => [server.name, server.status]),
    [
      ['x y', 'failed'],
      ['other', 'connected'],
    ],
  );
  assert.equal((await action('x y', '/reconnect')).status, 200);
  assert.deepEqual(mcp.calls.reconnect, ['x\u0007y']);
});

test('at most MAX_MCP_SERVERS servers are shown and the others cannot be addressed', async (t) => {
  const { mcp, list, action } = await start(t);
  mcp.servers = named(MAX_MCP_SERVERS + 5);
  const servers = await list();
  assert.equal(servers.length, MAX_MCP_SERVERS);
  assert.equal(servers.at(-1).name, `srv-${String(MAX_MCP_SERVERS - 1).padStart(3, '0')}`);
  const hidden = await action(`srv-${String(MAX_MCP_SERVERS).padStart(3, '0')}`, '/reconnect');
  assert.equal(hidden.status, 404);
  assert.deepEqual(mcp.calls.reconnect, []);
});

test('a server is addressed by its shown name: unknown names are 404 and percent encoding decodes', async (t) => {
  const { mcp, action, call, path } = await start(t);
  const servers = {
    'my server': 'my server',
    'with/slash': 'with/slash',
    'ünï©ode ✓': 'ünï©ode ✓',
    '100%': '100%',
    'a?b#c': 'a?b#c',
    'ctl\u0007name': 'ctl name',
  };
  mcp.servers = Object.keys(servers).map((name) => ({ name, status: 'connected' }));
  for (const [index, [real, shown]] of Object.entries(servers).entries()) {
    const response = await action(shown, '/enabled', { enabled: true });
    assert.equal(response.status, 200, shown);
    assert.equal(mcp.calls.toggle[index].name, real, shown);
  }

  const refused = {
    'an unknown name': encodeURIComponent('nope'),
    'the real name when it was cleaned': encodeURIComponent('ctl\u0007name'),
    'a name in another case': encodeURIComponent('MY SERVER'),
    'an unescaped slash': 'with/slash',
    'a malformed escape': '%E0%A4%A',
    'an empty name': '',
    'a name past the route limit': 'n'.repeat(ROUTE_TEXT_PARAM_MAX_CHARS + 1),
  };
  const requests = {
    reconnect: { method: 'POST', suffix: '/reconnect', json: {} },
    enabled: { method: 'POST', suffix: '/enabled', json: { enabled: true } },
    auth: { method: 'POST', suffix: '/auth', json: {} },
    callback: {
      method: 'POST',
      suffix: '/auth/callback',
      json: { url: 'http://localhost:1/callback?code=x&state=y' },
    },
    'sign out': { method: 'DELETE', suffix: '/auth', json: undefined },
  };
  const before = mcp.calls.toggle.length;
  for (const [name, segment] of Object.entries(refused)) {
    for (const [request, { method, suffix, json }] of Object.entries(requests)) {
      const response = await call({ method, path: path(`/${segment}${suffix}`), json });
      assert.equal(response.status, 404, `${name} ${request}`);
      assert.equal(errorCode(response), 'not_found', `${name} ${request}`);
    }
  }
  assert.equal(mcp.calls.toggle.length, before);
  assert.deepEqual(mcp.calls.reconnect, []);
  assert.deepEqual(mcp.calls.authenticate, []);
  assert.deepEqual(mcp.calls.clearAuth, []);
});

test('the routes need a live session: unknown is 404 and failed is 409', async (t) => {
  const { mcp, call, queries, session } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'connected' }];
  const routes = {
    list: { method: 'GET', suffix: '', json: undefined },
    reconnect: { method: 'POST', suffix: '/alpha/reconnect', json: {} },
    enabled: { method: 'POST', suffix: '/alpha/enabled', json: { enabled: true } },
    auth: { method: 'POST', suffix: '/alpha/auth', json: {} },
    callback: {
      method: 'POST',
      suffix: '/alpha/auth/callback',
      json: { url: 'http://localhost:1/callback?code=x&state=y' },
    },
    signOut: { method: 'DELETE', suffix: '/alpha/auth', json: undefined },
  };
  /** @param {string} sessionId */
  const attempts = (sessionId) =>
    Object.entries(routes).map(async ([name, { method, suffix, json }]) => ({
      name,
      response: await call({ method, path: `/api/sessions/${sessionId}/mcp${suffix}`, json }),
    }));

  for (const { name, response } of await Promise.all(attempts(UNKNOWN_SESSION))) {
    assert.equal(response.status, 404, name);
    assert.equal(errorCode(response), 'not_found', name);
  }
  queries[0].fail(new Error('dead'));
  await settle();
  for (const { name, response } of await Promise.all(attempts(session.id))) {
    assert.equal(response.status, 409, name);
    assert.equal(errorCode(response), 'not_live', name);
  }
  assert.deepEqual(mcp.calls.reconnect, []);
  assert.deepEqual(mcp.calls.toggle, []);
  assert.deepEqual(mcp.calls.clearAuth, []);
});

test('a status request that Claude Code cannot answer is a 409 not_live', async (t) => {
  const { mcp, call, path } = await start(t);
  mcp.statusError = new Error('control request failed');
  const response = await call({ path: path() });
  assert.equal(response.status, 409);
  assert.equal(errorCode(response), 'not_live');
  assert.equal(response.text.includes('control request failed'), false);
});

test('request bodies are validated', async (t) => {
  const { mcp, call, path } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'connected' }];
  const cases = {
    'reconnect with a field': { suffix: '/alpha/reconnect', json: { force: true } },
    'auth with a field': { suffix: '/alpha/auth', json: { force: true } },
    'enabled without a value': { suffix: '/alpha/enabled', json: {} },
    'enabled with a string': { suffix: '/alpha/enabled', json: { enabled: 'yes' } },
    'enabled with an extra field': { suffix: '/alpha/enabled', json: { enabled: true, x: 1 } },
    'callback without a url': { suffix: '/alpha/auth/callback', json: {} },
    'callback with a number': { suffix: '/alpha/auth/callback', json: { url: 5 } },
    'callback with a blank url': { suffix: '/alpha/auth/callback', json: { url: '  ' } },
    'callback with an extra field': {
      suffix: '/alpha/auth/callback',
      json: { url: 'http://localhost/x', x: 1 },
    },
  };
  for (const [name, { suffix, json }] of Object.entries(cases)) {
    const response = await call({ method: 'POST', path: path(suffix), json });
    assert.equal(response.status, 400, name);
    assert.equal(errorCode(response), 'bad_request', name);
  }
  assert.deepEqual(mcp.calls.reconnect, []);
  assert.deepEqual(mcp.calls.toggle, []);
  assert.deepEqual(mcp.calls.authenticate, []);
});

test('a second reconnect of the same server is a 429 with Retry-After until the cooldown ends', async (t) => {
  const clock = { now: 1_000_000 };
  const { mcp, action } = await start(t, { now: () => clock.now });
  mcp.servers = [
    { name: 'alpha', status: 'failed' },
    { name: 'beta', status: 'failed' },
  ];
  assert.equal((await action('alpha', '/reconnect')).status, 200);

  const steps = [
    { advance: 0, status: 429, retryAfter: '5' },
    { advance: 2_000, status: 429, retryAfter: '3' },
    { advance: 2_999, status: 429, retryAfter: '1' },
    { advance: 1, status: 200, retryAfter: undefined },
    { advance: 0, status: 429, retryAfter: '5' },
  ];
  for (const { advance, status, retryAfter } of steps) {
    clock.now += advance;
    const response = await action('alpha', '/reconnect');
    const label = `+${advance}ms`;
    assert.equal(response.status, status, label);
    assert.equal(response.headers['retry-after'], retryAfter, label);
    if (status === 429) {
      assert.equal(errorCode(response), 'rate_limited', label);
    }
  }
  assert.equal(MCP_RECONNECT_MIN_INTERVAL_MS, 5_000);
  assert.deepEqual(mcp.calls.reconnect, ['alpha', 'alpha']);

  assert.equal((await action('beta', '/reconnect')).status, 200);
  assert.deepEqual(mcp.calls.reconnect, ['alpha', 'alpha', 'beta']);
});

test('reconnect and enabled answer with the refreshed list', async (t) => {
  const { mcp, action } = await start(t);
  mcp.servers = [
    { name: 'alpha', status: 'failed', error: 'down' },
    { name: 'beta', status: 'failed', error: 'down' },
  ];
  mcp.reconnectGate = async () => {
    const alpha = mcp.servers[0];
    alpha.status = 'connected';
    delete alpha.error;
  };
  const reconnected = await action('alpha', '/reconnect');
  assert.equal(reconnected.status, 200);
  assert.deepEqual(reconnected.json, {
    servers: [
      { name: 'alpha', status: 'connected', toolCount: 0 },
      { name: 'beta', status: 'failed', toolCount: 0, error: 'down' },
    ],
  });

  const cases = {
    disable: { enabled: false, status: 'disabled' },
    enable: { enabled: true, status: 'connected' },
  };
  for (const [name, { enabled, status }] of Object.entries(cases)) {
    const response = await action('beta', '/enabled', { enabled });
    assert.equal(response.status, 200, name);
    assert.deepEqual(
      response.json.servers.map((/** @type {any} */ server) => [server.name, server.status]),
      [
        ['alpha', 'connected'],
        ['beta', status],
      ],
      name,
    );
  }
  assert.deepEqual(mcp.calls.toggle, [
    { name: 'beta', enabled: false },
    { name: 'beta', enabled: true },
  ]);
});

test('a reconnect that fails is still a 200 with what the server shows now', async (t) => {
  const { mcp, action } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'pending' }];
  mcp.reconnectGate = async () => {
    Object.assign(mcp.servers[0], { status: 'failed', error: 'refused by the server' });
  };
  mcp.reconnectError = new Error('refused by the server');
  const response = await action('alpha', '/reconnect');
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.servers, [
    { name: 'alpha', status: 'failed', toolCount: 0, error: 'refused by the server' },
  ]);
});

test('an action that never finishes is answered when the action timeout passes', async (t) => {
  const { mcp, action } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'pending' }];
  /** @type {() => void} */
  let reached = () => {};
  const entered = new Promise((resolve) => {
    reached = () => resolve(undefined);
  });
  mcp.reconnectGate = () => {
    reached();
    return new Promise(() => {});
  };
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  let answered = false;
  const pending = action('alpha', '/reconnect').then((response) => {
    answered = true;
    return response;
  });
  await entered;
  await settle();
  assert.equal(answered, false);
  mock.timers.tick(30_000);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.servers, [{ name: 'alpha', status: 'pending', toolCount: 0 }]);
  assert.deepEqual(mcp.calls.reconnect, ['alpha']);
});

test('the sign in is browser when Claude Code has the controls and terminal when it has not, for needs-auth only', async (t) => {
  const statuses = ['needs-auth', 'connected', 'failed', 'pending', 'disabled'];
  const cases = {
    'with the controls': { authControls: true, signIn: 'browser' },
    'without the controls': { authControls: false, signIn: 'terminal' },
  };
  for (const [name, { authControls, signIn }] of Object.entries(cases)) {
    const { list } = await start(t, {
      setup(mcp) {
        mcp.authControls = authControls;
        mcp.servers = statuses.map((status, i) => ({ name: `srv-${i}`, status }));
      },
    });
    assert.deepEqual(
      (await list()).map((/** @type {any} */ server) => server.signIn),
      [signIn, undefined, undefined, undefined, undefined],
      name,
    );
  }
});

test('sign out is offered for a remote server with a sign in to clear, when Claude Code can clear it', async (t) => {
  const cases = {
    'connected over http': { status: 'connected', config: { type: 'http' }, signOut: true },
    'failed over sse': { status: 'failed', config: { type: 'sse' }, signOut: true },
    'connecting over http': { status: 'pending', config: { type: 'http' }, signOut: true },
    'needing a sign in': { status: 'needs-auth', config: { type: 'http' }, signOut: false },
    disabled: { status: 'disabled', config: { type: 'http' }, signOut: false },
    stdio: { status: 'connected', config: { type: 'stdio' }, signOut: false },
    'a claude.ai connector': {
      status: 'connected',
      config: { type: 'claudeai-proxy' },
      signOut: false,
    },
    'no configuration': { status: 'connected', config: undefined, signOut: false },
  };
  for (const [name, clearAuthControl] of Object.entries({
    'with the control': true,
    'without it': false,
  })) {
    const { list } = await start(t, {
      setup(mcp) {
        mcp.clearAuthControl = clearAuthControl;
        mcp.servers = Object.values(cases).map(({ status, config }, i) => ({
          name: `srv-${i}`,
          status,
          config,
        }));
      },
    });
    assert.deepEqual(
      (await list()).map((/** @type {any} */ server) => server.signOut),
      Object.values(cases).map(({ signOut }) => (clearAuthControl && signOut ? true : undefined)),
      name,
    );
  }
});

test('sign out clears the sign in before it reconnects, and answers with the refreshed list', async (t) => {
  const { mcp, call, path } = await start(t);
  mcp.servers = [
    { name: 'alpha', status: 'connected', config: { type: 'http' } },
    { name: 'beta', status: 'connected', config: { type: 'sse' } },
  ];
  /** @type {number[]} */
  const clearedBeforeReconnect = [];
  mcp.reconnectGate = async () => {
    clearedBeforeReconnect.push(mcp.calls.clearAuth.length);
  };
  const response = await call({ method: 'DELETE', path: path('/alpha/auth') });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, {
    servers: [
      { name: 'alpha', status: 'needs-auth', toolCount: 0, transport: 'http', signIn: 'browser' },
      { name: 'beta', status: 'connected', toolCount: 0, transport: 'sse', signOut: true },
    ],
  });
  assert.deepEqual(mcp.calls.clearAuth, ['alpha']);
  assert.deepEqual(mcp.calls.reconnect, ['alpha']);
  assert.deepEqual(clearedBeforeReconnect, [1]);
});

test('sign out errors keep their codes and statuses, and it shares the reconnect throttle', async (t) => {
  const clock = { now: 1_000_000 };
  const { mcp, call, path, action } = await start(t, { now: () => clock.now });
  mcp.servers = [
    { name: 'remote', status: 'connected', config: { type: 'http' } },
    { name: 'local', status: 'connected', config: { type: 'stdio' } },
  ];
  const signOut = (/** @type {string} */ name) =>
    call({ method: 'DELETE', path: path(`/${name}/auth`) });

  const unavailable = await signOut('local');
  assert.equal(unavailable.status, 409);
  assert.equal(errorCode(unavailable), 'auth_unavailable');

  assert.equal((await action('remote', '/reconnect')).status, 200);
  const throttled = await signOut('remote');
  assert.equal(throttled.status, 429);
  assert.equal(errorCode(throttled), 'rate_limited');
  assert.equal(throttled.headers['retry-after'], '5');

  clock.now += MCP_RECONNECT_MIN_INTERVAL_MS;
  mcp.clearAuthError = new Error('keychain SECRETDETAIL');
  const refused = await signOut('remote');
  assert.equal(refused.status, 409);
  assert.equal(errorCode(refused), 'auth_failed');
  assert.equal(refused.text.includes('SECRETDETAIL'), false);

  clock.now += MCP_RECONNECT_MIN_INTERVAL_MS;
  mcp.clearAuthError = undefined;
  assert.equal((await signOut('remote')).status, 200);
  assert.equal((await action('remote', '/reconnect')).status, 429);
  assert.deepEqual(mcp.calls.clearAuth, ['remote', 'remote']);
  assert.deepEqual(mcp.calls.reconnect, ['remote', 'remote']);
});

test('sign out is auth_unavailable when Claude Code cannot clear a sign in', async (t) => {
  const { mcp, call, path } = await start(t, {
    setup(state) {
      state.clearAuthControl = false;
      state.servers = [{ name: 'remote', status: 'connected', config: { type: 'http' } }];
    },
  });
  const response = await call({ method: 'DELETE', path: path('/remote/auth') });
  assert.equal(response.status, 409);
  assert.equal(errorCode(response), 'auth_unavailable');
  assert.deepEqual(mcp.calls.reconnect, []);
});

test('a stream replays the MCP servers after the task list and before the models', async (t) => {
  const { mcp, open, session } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'connected' }];
  const stream = await open({ path: `/api/stream?session=${session.id}` });
  const frames = await stream.take(7);
  assert.deepEqual(
    frames.map((frame) => frame.event ?? 'retry'),
    ['retry', 'hello', 'sessions', 'reset', 'tasks', 'mcp', 'models'],
  );
  assert.equal(frames[5].id, undefined);
  assert.equal(frames[5].data.sessionId, session.id);
});

test('a change made through an action is pushed to the stream', async (t) => {
  const { mcp, open, session, action } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'connected' }];
  const stream = await open({ path: `/api/stream?session=${session.id}` });
  await stream.nextWhere(
    (frame) => frame.event === 'mcp' && frame.data.servers[0]?.status === 'connected',
  );
  assert.equal((await action('alpha', '/enabled', { enabled: false })).status, 200);
  const pushed = await stream.nextEvent('mcp');
  assert.equal(pushed.id, undefined);
  assert.deepEqual(pushed.data.servers, [{ name: 'alpha', status: 'disabled', toolCount: 0 }]);
});

test('the status is polled only while a stream watches the session', async (t) => {
  const { mcp, open, session } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'connected' }];
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setInterval'] });
  const polls = () => mcp.calls.status;
  const path = `/api/stream?session=${session.id}`;
  const startedAt = polls();

  const first = await open({ path });
  await first.nextEvent('mcp');
  assert.equal(polls(), startedAt + 1);
  mock.timers.tick(MCP_POLL_MS);
  assert.equal(polls(), startedAt + 2);

  const second = await open({ path });
  await second.nextEvent('mcp');
  const withTwo = polls();
  mock.timers.tick(MCP_POLL_MS);
  assert.equal(polls(), withTwo + 1);

  first.close();
  await settle();
  mock.timers.tick(MCP_POLL_MS);
  await settle();
  assert.ok(polls() > withTwo);

  second.close();
  await waitFor(async () => {
    const before = polls();
    mock.timers.tick(MCP_POLL_MS);
    await settle();
    return polls() === before;
  }, 'the poll to stop');
  const stopped = polls();
  for (let i = 0; i < 5; i += 1) {
    mock.timers.tick(MCP_POLL_MS);
    await settle();
  }
  assert.equal(polls(), stopped);

  const third = await open({ path });
  await third.nextEvent('mcp');
  assert.equal(polls(), stopped + 1);
  mock.timers.tick(MCP_POLL_MS);
  assert.equal(polls(), stopped + 2);
});

test('closing the session stops the poll even while a stream is open', async (t) => {
  const { mcp, open, session, call } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'connected' }];
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setInterval'] });
  const stream = await open({ path: `/api/stream?session=${session.id}` });
  await stream.nextEvent('mcp');
  mock.timers.tick(MCP_POLL_MS);
  const running = mcp.calls.status;

  const closed = await call({ method: 'DELETE', path: `/api/sessions/${session.id}` });
  assert.equal(closed.status, 204);
  await settle();
  const afterClose = mcp.calls.status;
  assert.ok(afterClose >= running);
  for (let i = 0; i < 5; i += 1) {
    mock.timers.tick(MCP_POLL_MS);
    await settle();
  }
  assert.equal(mcp.calls.status, afterClose);
  await stream.nextWhere((frame) => frame.event === 'session_gone');
});

test('a failing poll is retried at the next tick and the stream carries on', async (t) => {
  const { mcp, open, session } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'connected' }];
  mcp.statusError = new Error('control channel busy');
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setInterval'] });
  const stream = await open({ path: `/api/stream?session=${session.id}` });
  assert.deepEqual((await stream.nextEvent('mcp')).data.servers, []);
  await waitFor(() => mcp.calls.status >= 1, 'the first poll');
  await settle();

  mcp.statusError = undefined;
  mock.timers.tick(MCP_POLL_MS);
  const recovered = await stream.nextEvent('mcp');
  assert.deepEqual(
    recovered.data.servers.map((/** @type {any} */ server) => server.name),
    ['alpha'],
  );
});

test('a failed session shows its servers as they were and is never polled', async (t) => {
  const { mcp, open, session, queries } = await start(t);
  mcp.servers = [{ name: 'alpha', status: 'connected' }];
  queries[0].fail(new Error('dead'));
  await settle();
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setInterval'] });
  const before = mcp.calls.status;
  const stream = await open({ path: `/api/stream?session=${session.id}` });
  assert.deepEqual((await stream.nextEvent('mcp')).data.servers, []);
  await settle();
  mock.timers.tick(MCP_POLL_MS * 3);
  await settle();
  assert.equal(mcp.calls.status, before);
});

test('stopping a watch twice does not stop the poll of another watcher', async (t) => {
  let polls = 0;
  const panel = createMcpPanel({
    query: {
      mcpServerStatus: async () => {
        polls += 1;
        return [];
      },
      reconnectMcpServer: async () => undefined,
      toggleMcpServer: async () => undefined,
    },
    secrets: [],
    now: () => 0,
    label: 'Claude Code',
    canToggle: true,
  });
  t.after(() => {
    panel.close();
    mock.timers.reset();
  });
  mock.timers.enable({ apis: ['setInterval'] });
  const stopFirst = panel.watch();
  const stopSecond = panel.watch();
  stopFirst();
  stopFirst();
  await settle();
  const before = polls;
  mock.timers.tick(MCP_POLL_MS);
  await settle();
  assert.equal(polls, before + 1);

  stopSecond();
  mock.timers.tick(MCP_POLL_MS * 3);
  await settle();
  assert.equal(polls, before + 1);
});

test('a status that arrives after a newer one is dropped', async () => {
  /** @type {((value: any[]) => void)[]} */
  const pending = [];
  const panel = createMcpPanel({
    query: {
      mcpServerStatus: () => new Promise((resolve) => pending.push(resolve)),
      reconnectMcpServer: async () => undefined,
      toggleMcpServer: async () => undefined,
    },
    secrets: [],
    now: () => 0,
    label: 'Claude Code',
    canToggle: true,
  });
  const seen = /** @type {string[][]} */ ([]);
  panel.onChange((servers) => seen.push(servers.map((server) => server.status)));
  const older = panel.refresh();
  const newer = panel.refresh();
  pending[1]([{ name: 'github', status: 'connected' }]);
  await newer;
  pending[0]([{ name: 'github', status: 'pending' }]);
  assert.deepEqual(
    (await older).map((server) => server.status),
    ['connected'],
  );
  assert.deepEqual(seen, [['connected']]);
  panel.close();
});

test('a panel refuses to toggle a server when the agent cannot', async () => {
  const cases = {
    'agent that cannot': { canToggle: false, toggleMcpServer: async () => undefined },
    'query without a toggle': { canToggle: true, toggleMcpServer: undefined },
  };
  for (const [name, { canToggle, toggleMcpServer }] of Object.entries(cases)) {
    const panel = createMcpPanel({
      query: {
        mcpServerStatus: async () => [{ name: 'github', status: 'connected' }],
        reconnectMcpServer: async () => undefined,
        toggleMcpServer,
      },
      secrets: [],
      now: () => 0,
      label: 'pi',
      canToggle,
    });
    await panel.refresh();
    await assert.rejects(
      panel.setEnabled('github', false),
      { code: 'bad_request', message: 'pi cannot enable or disable a server here' },
      name,
    );
    panel.close();
  }
});
