import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_MCP_AUTH_FLOWS,
  MCP_AUTH_FLOW_TTL_MS,
  MCP_AUTH_MAX_ATTEMPTS,
  MCP_AUTH_MIN_INTERVAL_MS,
  MCP_AUTH_URL_MAX_CHARS,
} from '../../src/server/constants.js';
import { DomainError } from '../../src/server/errors.js';
import { createAuthFlows } from '../../src/server/mcp-auth.js';
import { startTestApp } from '../helpers/app.js';
import { isDomainError } from '../helpers/errors.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { assistantText, system } from '../helpers/sdk-fixtures.js';
import { settle } from '../helpers/wait.js';

const AUTH_URL =
  'https://auth.example.com/authorize?client_id=abc&state=flow-state&redirect_uri=http%3A%2F%2Flocalhost%3A51234%2Fcallback';
const REDIRECT = 'http://localhost:51234/callback';
const CODE = 'AUTHCODE-s3cr3t-0123456789';

const defaultAnswer = () => ({
  authUrl: AUTH_URL,
  requiresUserAction: true,
  callbackExpected: true,
  state: 'flow-state',
  callbackPort: 51234,
});

/**
 * @param {Record<string, string>} [params]
 * @param {string} [base]
 */
const pasted = (params = {}, base = REDIRECT) =>
  `${base}?${new URLSearchParams({ code: CODE, state: 'flow-state', ...params })}`;

/**
 * @param {{answer?: any, controls?: boolean, submitError?: Error, clearError?: Error, openUrl?: import('../../src/server/host-browser.js').OpenUrl}} [options] an answer that is given as undefined stays undefined
 */
function setup(options = {}) {
  const { controls = true, submitError, clearError, openUrl } = options;
  const answer = 'answer' in options ? options.answer : defaultAnswer();
  const clock = { now: 1_000_000 };
  /** @type {{authenticate: string[], submit: {name: string, url: string}[], clear: string[]}} */
  const calls = { authenticate: [], submit: [], clear: [] };
  /** @type {import('../../src/server/mcp-auth.js').McpAuthControls} */
  const query = controls
    ? {
        async mcpAuthenticate(name) {
          calls.authenticate.push(name);
          if (answer instanceof Error) {
            throw answer;
          }
          return answer;
        },
        async mcpSubmitOAuthCallbackUrl(name, url) {
          calls.submit.push({ name, url });
          if (submitError) {
            throw submitError;
          }
        },
        async mcpClearAuth(name) {
          calls.clear.push(name);
          if (clearError) {
            throw clearError;
          }
        },
      }
    : {};
  const flows = createAuthFlows({ query, now: () => clock.now, openUrl });
  return { flows, clock, calls, query };
}

/** @param {{clock: {now: number}}} context */
const waitOutThrottle = ({ clock }) => {
  clock.now += MCP_AUTH_MIN_INTERVAL_MS;
};

test('start returns the sign in address and a flow that expires after the time to live', async () => {
  const { flows, clock, calls } = setup();
  const started = await flows.start('alpha');
  assert.deepEqual(started, {
    status: 'pending',
    authUrl: AUTH_URL,
    paste: true,
    openedOnHost: false,
    expiresAt: clock.now + MCP_AUTH_FLOW_TTL_MS,
  });
  assert.deepEqual(calls.authenticate, ['alpha']);
});

test('start opens the sign in page with the host opener and says whether it took it', async () => {
  for (const [name, took] of Object.entries({ 'the opener took it': true, 'it failed': false })) {
    /** @type {string[]} */
    const opened = [];
    const { flows } = setup({
      openUrl: async (url) => {
        opened.push(url);
        return took;
      },
    });
    const started = await flows.start('alpha');
    assert.equal(started.status === 'pending' && started.openedOnHost, took, name);
    assert.deepEqual(opened, [AUTH_URL], name);
  }
});

test('start never opens on the host a page whose sign in finishes elsewhere, or a refused one', async () => {
  const cases = {
    'a connector that signs in on its own site': { ...defaultAnswer(), callbackExpected: false },
    'an address that is not a web address': { ...defaultAnswer(), authUrl: 'file:///etc/passwd' },
    'a redirect that is not local': {
      ...defaultAnswer(),
      authUrl: AUTH_URL.replace(
        encodeURIComponent('http://localhost:51234/callback'),
        encodeURIComponent('https://evil.example/cb'),
      ),
    },
  };
  for (const [name, answer] of Object.entries(cases)) {
    /** @type {string[]} */
    const opened = [];
    const { flows } = setup({
      answer,
      openUrl: async (url) => {
        opened.push(url);
        return true;
      },
    });
    await flows.start('alpha').catch(() => undefined);
    assert.deepEqual(opened, [], name);
  }
});

test('start accepts only a plain web address as the sign in address', async () => {
  const cases = {
    https: { authUrl: AUTH_URL, ok: true },
    http: { authUrl: AUTH_URL.replace('https:', 'http:'), ok: true },
    'a fragment': { authUrl: `${AUTH_URL}#x`, ok: true },
    'at the length limit': {
      authUrl: `${AUTH_URL}&p=${'x'.repeat(MCP_AUTH_URL_MAX_CHARS - AUTH_URL.length - 3)}`,
      ok: true,
    },
    'past the length limit': {
      authUrl: `${AUTH_URL}&p=${'x'.repeat(MCP_AUTH_URL_MAX_CHARS - AUTH_URL.length)}`,
      ok: false,
    },
    'a javascript address': { authUrl: 'javascript:alert(1)', ok: false },
    'a file address': { authUrl: 'file:///etc/passwd', ok: false },
    'an ftp address': { authUrl: 'ftp://auth.example.com/', ok: false },
    'a data address': { authUrl: 'data:text/html,hi', ok: false },
    credentials: { authUrl: 'https://user:pass@auth.example.com/authorize?state=s', ok: false },
    'a user name': { authUrl: 'https://user@auth.example.com/authorize?state=s', ok: false },
    'not a url': { authUrl: 'not a url', ok: false },
    empty: { authUrl: '', ok: false },
    missing: { authUrl: undefined, ok: false },
    'a number': { authUrl: 5, ok: false },
    'an object': { authUrl: { href: AUTH_URL }, ok: false },
  };
  for (const [name, { authUrl, ok }] of Object.entries(cases)) {
    const { flows } = setup({ answer: { ...defaultAnswer(), authUrl } });
    if (ok) {
      assert.equal((await flows.start('alpha')).status, 'pending', name);
    } else {
      await assert.rejects(flows.start('alpha'), isDomainError('auth_unavailable'), name);
    }
  }
});

test('start normalizes the address it hands back', async () => {
  const { flows } = setup({
    answer: {
      ...defaultAnswer(),
      authUrl:
        'HTTPS://Auth.Example.COM:443/authorize?state=flow-state&redirect_uri=http%3A%2F%2Flocalhost%3A51234%2Fcallback',
    },
  });
  const started = await flows.start('alpha');
  assert.equal(
    'authUrl' in started && started.authUrl,
    'https://auth.example.com/authorize?state=flow-state&redirect_uri=http%3A%2F%2Flocalhost%3A51234%2Fcallback',
  );
});

test('paste is false when no callback is expected, and nothing waits for one', async () => {
  const { flows } = setup({ answer: { ...defaultAnswer(), callbackExpected: false } });
  const started = await flows.start('alpha');
  assert.equal('paste' in started && started.paste, false);
  assert.equal(started.status, 'pending');
  await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'));
});

test('callbackExpected counts as true when it is left out or is anything but false', async () => {
  const cases = { 'left out': undefined, true: true, null: null, zero: 0 };
  for (const [name, callbackExpected] of Object.entries(cases)) {
    const { flows } = setup({ answer: { ...defaultAnswer(), callbackExpected } });
    const started = await flows.start('alpha');
    assert.equal('paste' in started && started.paste, true, name);
  }
});

test('start is authorized when no user action is required', async () => {
  const cases = {
    'requiresUserAction false': { ...defaultAnswer(), requiresUserAction: false },
    'requiresUserAction false and no address': { requiresUserAction: false },
    'no answer at all': undefined,
    'a null answer': null,
  };
  for (const [name, answer] of Object.entries(cases)) {
    const { flows } = setup({ answer });
    assert.deepEqual(await flows.start('alpha'), { status: 'authorized' }, name);
    await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'), name);
  }
});

test('start needs a state and a redirect that can be checked', async () => {
  const withRedirect = (/** @type {string} */ redirect) =>
    `https://auth.example.com/authorize?state=flow-state&redirect_uri=${encodeURIComponent(redirect)}`;
  const cases = {
    'a state in the answer': { answer: defaultAnswer(), ok: true },
    'a state only in the address': {
      answer: { ...defaultAnswer(), state: undefined },
      ok: true,
    },
    'no state anywhere': {
      answer: {
        ...defaultAnswer(),
        state: undefined,
        authUrl: `https://auth.example.com/authorize?redirect_uri=${encodeURIComponent(REDIRECT)}`,
      },
      ok: false,
    },
    'an empty state': {
      answer: {
        ...defaultAnswer(),
        state: '',
        authUrl: `https://auth.example.com/authorize?redirect_uri=${encodeURIComponent(REDIRECT)}`,
      },
      ok: false,
    },
    'a redirect on 127.0.0.1': {
      answer: { ...defaultAnswer(), authUrl: withRedirect('http://127.0.0.1:3118/cb') },
      ok: true,
    },
    'a redirect on ::1': {
      answer: { ...defaultAnswer(), authUrl: withRedirect('http://[::1]:3118/cb') },
      ok: true,
    },
    'a redirect on a remote host': {
      answer: { ...defaultAnswer(), authUrl: withRedirect('http://evil.example.com/cb') },
      ok: false,
    },
    'a redirect over https': {
      answer: { ...defaultAnswer(), authUrl: withRedirect('https://localhost:3118/cb') },
      ok: false,
    },
    'the port when no redirect is named': {
      answer: {
        ...defaultAnswer(),
        authUrl: 'https://auth.example.com/authorize?state=flow-state',
      },
      ok: true,
    },
    'no redirect and no port': {
      answer: {
        ...defaultAnswer(),
        callbackPort: undefined,
        authUrl: 'https://auth.example.com/authorize?state=flow-state',
      },
      ok: false,
    },
    'no redirect and port 0': {
      answer: {
        ...defaultAnswer(),
        callbackPort: 0,
        authUrl: 'https://auth.example.com/authorize?state=flow-state',
      },
      ok: false,
    },
    'no redirect and port 65536': {
      answer: {
        ...defaultAnswer(),
        callbackPort: 65_536,
        authUrl: 'https://auth.example.com/authorize?state=flow-state',
      },
      ok: false,
    },
    'no redirect and a fractional port': {
      answer: {
        ...defaultAnswer(),
        callbackPort: 80.5,
        authUrl: 'https://auth.example.com/authorize?state=flow-state',
      },
      ok: false,
    },
    'no redirect and a port as text': {
      answer: {
        ...defaultAnswer(),
        callbackPort: '51234',
        authUrl: 'https://auth.example.com/authorize?state=flow-state',
      },
      ok: false,
    },
  };
  for (const [name, { answer, ok }] of Object.entries(cases)) {
    const { flows } = setup({ answer });
    if (ok) {
      assert.equal((await flows.start('alpha')).status, 'pending', name);
    } else {
      await assert.rejects(flows.start('alpha'), isDomainError('auth_unavailable'), name);
      await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'), name);
    }
  }
});

test('a redirect in the address that is not usable as one falls back to the callback port', async () => {
  const cases = {
    'a custom scheme': 'myapp://callback',
    credentials: 'http://u:p@localhost:3118/cb',
    'not an address': 'nonsense',
  };
  for (const [name, redirect] of Object.entries(cases)) {
    const authUrl = `https://auth.example.com/authorize?state=flow-state&redirect_uri=${encodeURIComponent(redirect)}`;
    const { flows, calls } = setup({ answer: { ...defaultAnswer(), authUrl } });
    await flows.start('alpha');
    await assert.rejects(
      flows.complete('alpha', pasted({}, 'http://localhost:3118/cb')),
      isDomainError('bad_callback'),
      name,
    );
    await flows.complete('alpha', pasted());
    assert.equal(calls.submit.length, 1, name);
  }
});

test('start is throttled per server, and the throttle counts failed starts too', async () => {
  const context = setup();
  const { flows, clock } = context;
  await flows.start('alpha');
  const steps = [
    { advance: 0, retryAfter: 2 },
    { advance: 1, retryAfter: 2 },
    { advance: 999, retryAfter: 1 },
    { advance: 999, retryAfter: 1 },
    { advance: 1, retryAfter: null },
  ];
  for (const { advance, retryAfter } of steps) {
    clock.now += advance;
    if (retryAfter === null) {
      assert.equal((await flows.start('alpha')).status, 'pending', `+${advance}`);
      continue;
    }
    await assert.rejects(
      flows.start('alpha'),
      (err) =>
        err instanceof DomainError &&
        err.code === 'rate_limited' &&
        err.retryAfterSeconds === retryAfter,
      `+${advance}`,
    );
  }
  assert.equal((await flows.start('beta')).status, 'pending');
  assert.equal(context.calls.authenticate.filter((name) => name === 'alpha').length, 2);

  const failing = setup({ answer: new Error('policy') });
  await assert.rejects(failing.flows.start('alpha'), isDomainError('auth_unavailable'));
  await assert.rejects(failing.flows.start('alpha'), isDomainError('rate_limited'));
  assert.deepEqual(failing.calls.authenticate, ['alpha']);
});

test('the throttle remembers a bounded number of servers, forgetting the oldest first', async () => {
  const { flows } = setup();
  const names = Array.from({ length: MAX_MCP_AUTH_FLOWS * 4 + 1 }, (_item, i) => `srv-${i}`);
  for (const name of names) {
    await flows.start(name);
  }
  await assert.rejects(flows.start(names[1]), isDomainError('rate_limited'));
  assert.equal((await flows.start(names[0])).status, 'pending');
});

test('start is auth_unavailable when Claude Code rejects it or lacks the controls', async () => {
  const rejected = setup({ answer: new Error('server does not support OAuth for this client') });
  await assert.rejects(rejected.flows.start('alpha'), (err) => {
    assert.ok(err instanceof DomainError);
    assert.equal(err.code, 'auth_unavailable');
    assert.equal(err.message.includes('server does not support'), false);
    return true;
  });

  const missing = setup({ controls: false });
  assert.equal(missing.flows.supported(), false);
  await assert.rejects(missing.flows.start('alpha'), isDomainError('auth_unavailable'));
  assert.deepEqual(missing.calls.authenticate, []);
});

test('supported needs both controls', () => {
  const both = {
    mcpAuthenticate: async () => undefined,
    mcpSubmitOAuthCallbackUrl: async () => undefined,
  };
  const cases = /** @type {Record<string, {query: any, supported: boolean}>} */ ({
    both: { query: both, supported: true },
    'authenticate only': { query: { mcpAuthenticate: both.mcpAuthenticate }, supported: false },
    'submit only': {
      query: { mcpSubmitOAuthCallbackUrl: both.mcpSubmitOAuthCallbackUrl },
      supported: false,
    },
    neither: { query: {}, supported: false },
    'controls that are not functions': {
      query: { mcpAuthenticate: 'yes', mcpSubmitOAuthCallbackUrl: true },
      supported: false,
    },
  });
  for (const [name, { query, supported }] of Object.entries(cases)) {
    const flows = createAuthFlows({ query, now: () => 0 });
    assert.equal(flows.supported(), supported, name);
  }
});

test('complete without a flow is no_auth_flow', async () => {
  const { flows, calls } = setup();
  await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'));
  assert.deepEqual(calls.submit, []);
});

test('complete after the time to live is no_auth_flow, and the last moment still works', async () => {
  const cases = {
    'one millisecond before the end': { advance: MCP_AUTH_FLOW_TTL_MS - 1, ok: true },
    'at the end': { advance: MCP_AUTH_FLOW_TTL_MS, ok: false },
    'after the end': { advance: MCP_AUTH_FLOW_TTL_MS + 60_000, ok: false },
  };
  for (const [name, { advance, ok }] of Object.entries(cases)) {
    const { flows, clock, calls } = setup();
    await flows.start('alpha');
    clock.now += advance;
    if (ok) {
      await flows.complete('alpha', pasted());
      assert.equal(calls.submit.length, 1, name);
    } else {
      await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'), name);
      assert.deepEqual(calls.submit, [], name);
    }
  }
});

test('a flow can be completed once', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  await flows.complete('alpha', pasted());
  await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'));
  assert.equal(calls.submit.length, 1);
});

test('two pastes of the same address at once replay it once', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  const outcomes = await Promise.allSettled([
    flows.complete('alpha', pasted()),
    flows.complete('alpha', pasted()),
  ]);
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  assert.equal(calls.submit.length, 1);
});

test('only MCP_AUTH_MAX_ATTEMPTS wrong pastes are allowed before the flow is gone', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  for (let attempt = 1; attempt <= MCP_AUTH_MAX_ATTEMPTS; attempt += 1) {
    await assert.rejects(
      flows.complete('alpha', pasted({}, 'http://localhost:1/callback')),
      isDomainError('bad_callback'),
      `attempt ${attempt}`,
    );
  }
  await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'));
  assert.deepEqual(calls.submit, []);
});

test('the last allowed attempt can still succeed', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  for (let attempt = 1; attempt < MCP_AUTH_MAX_ATTEMPTS; attempt += 1) {
    await assert.rejects(flows.complete('alpha', 'not a url'), isDomainError('bad_callback'));
  }
  await flows.complete('alpha', pasted());
  assert.equal(calls.submit.length, 1);
});

test('a pasted address that does not belong to the flow is bad_callback', async () => {
  const cases = {
    'another port': pasted({}, 'http://localhost:51235/callback'),
    'another host name': pasted({}, 'http://127.0.0.1:51234/callback'),
    'a remote host': pasted({}, 'http://evil.example.com:51234/callback'),
    'another path': pasted({}, 'http://localhost:51234/other'),
    'a path below': pasted({}, 'http://localhost:51234/callback/more'),
    'a trailing slash': pasted({}, 'http://localhost:51234/callback/'),
    'another case of the path': pasted({}, 'http://localhost:51234/Callback'),
    'the root': pasted({}, 'http://localhost:51234/'),
    'https instead of http': pasted({}, 'https://localhost:51234/callback'),
    credentials: pasted({}, 'http://user:pass@localhost:51234/callback'),
    'a user name': pasted({}, 'http://user@localhost:51234/callback'),
    'neither code nor error': `${REDIRECT}?state=flow-state`,
    'no query at all': REDIRECT,
    'an empty query': `${REDIRECT}?`,
    'a state but only in the fragment': `${REDIRECT}#code=${CODE}&state=flow-state`,
    'past the length limit': pasted({ pad: 'x'.repeat(MCP_AUTH_URL_MAX_CHARS) }),
    'not a url': 'not a url',
    'a path only': '/callback?code=abc&state=flow-state',
    empty: '',
    blank: '   ',
    'a javascript address': 'javascript:alert(1)',
    'an ftp address': `ftp://localhost:51234/callback?code=${CODE}&state=flow-state`,
    'a file address': 'file:///callback?code=abc&state=flow-state',
    'the sign in address itself': AUTH_URL,
  };
  for (const [name, address] of Object.entries(cases)) {
    const { flows, calls } = setup();
    await flows.start('alpha');
    await assert.rejects(flows.complete('alpha', address), isDomainError('bad_callback'), name);
    assert.deepEqual(calls.submit, [], name);
  }
});

test('a wrong address leaves the flow standing for the right one', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  await assert.rejects(
    flows.complete('alpha', pasted({}, 'http://localhost:9/callback')),
    isDomainError('bad_callback'),
  );
  await flows.complete('alpha', pasted());
  assert.equal(calls.submit.length, 1);
});

test('an address of the right place with another state is state_mismatch and the flow stands', async () => {
  const cases = {
    'another state': pasted({ state: 'other-state' }),
    'a longer state': pasted({ state: 'flow-state-and-more' }),
    'a shorter state': pasted({ state: 'flow-stat' }),
    'another case': pasted({ state: 'FLOW-STATE' }),
    'an empty state': pasted({ state: '' }),
    'no state': `${REDIRECT}?code=${CODE}`,
    'an error without a state': `${REDIRECT}?error=access_denied`,
  };
  for (const [name, address] of Object.entries(cases)) {
    const { flows, calls } = setup();
    await flows.start('alpha');
    await assert.rejects(flows.complete('alpha', address), isDomainError('state_mismatch'), name);
    assert.deepEqual(calls.submit, [], name);
    await flows.complete('alpha', pasted());
    assert.equal(calls.submit.length, 1, name);
  }
});

test('the state of the answer wins over the one in the address, and the address is the fallback', async () => {
  const cases = {
    'the answer state': {
      answer: { ...defaultAnswer(), state: 'from-answer' },
      accepted: 'from-answer',
      refused: 'flow-state',
    },
    'the address state': {
      answer: { ...defaultAnswer(), state: undefined },
      accepted: 'flow-state',
      refused: 'from-answer',
    },
  };
  for (const [name, { answer, accepted, refused }] of Object.entries(cases)) {
    const { flows, calls } = setup({ answer });
    await flows.start('alpha');
    await assert.rejects(
      flows.complete('alpha', pasted({ state: refused })),
      isDomainError('state_mismatch'),
      name,
    );
    await flows.complete('alpha', pasted({ state: accepted }));
    assert.equal(calls.submit.length, 1, name);
  }
});

test('an error parameter in the address is forwarded like a code', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  const address = `${REDIRECT}?error=access_denied&error_description=No&state=flow-state`;
  await flows.complete('alpha', address);
  assert.deepEqual(calls.submit, [{ name: 'alpha', url: address }]);
});

test('a control that rejects spends the flow and is auth_failed', async () => {
  const { flows, calls } = setup({ submitError: new Error(`bad code ${CODE}`) });
  await flows.start('alpha');
  await assert.rejects(flows.complete('alpha', pasted()), (err) => {
    assert.ok(err instanceof DomainError);
    assert.equal(err.code, 'auth_failed');
    assert.equal(err.message.includes(CODE), false);
    return true;
  });
  await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'));
  assert.equal(calls.submit.length, 1);
});

test('success replays the normalized address exactly once', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  const raw = `  HTTP://LocalHost:51234/callback?code=${CODE}&state=flow-state#fragment  \n`;
  await flows.complete('alpha', raw);
  assert.deepEqual(calls.submit, [
    {
      name: 'alpha',
      url: `http://localhost:51234/callback?code=${CODE}&state=flow-state#fragment`,
    },
  ]);
  await assert.rejects(flows.complete('alpha', raw), isDomainError('no_auth_flow'));
  assert.equal(calls.submit.length, 1);
});

test('a flow takes the redirect of the address, or else the callback port on localhost', async () => {
  const cases = {
    'a named redirect with its own path': {
      answer: {
        ...defaultAnswer(),
        authUrl: `https://auth.example.com/authorize?state=flow-state&redirect_uri=${encodeURIComponent('http://127.0.0.1:3118/oauth/cb')}`,
      },
      address: pasted({}, 'http://127.0.0.1:3118/oauth/cb'),
      refused: pasted({}, REDIRECT),
    },
    'the callback port': {
      answer: {
        ...defaultAnswer(),
        callbackPort: 4321,
        authUrl: 'https://auth.example.com/authorize?state=flow-state',
      },
      address: pasted({}, 'http://localhost:4321/callback'),
      refused: pasted({}, 'http://localhost:51234/callback'),
    },
  };
  for (const [name, { answer, address, refused }] of Object.entries(cases)) {
    const { flows, calls } = setup({ answer });
    await flows.start('alpha');
    await assert.rejects(flows.complete('alpha', refused), isDomainError('bad_callback'), name);
    await flows.complete('alpha', address);
    assert.equal(calls.submit.length, 1, name);
  }
});

test('flows are kept per server', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  await flows.start('beta');
  await flows.complete('beta', pasted());
  assert.deepEqual(
    calls.submit.map(({ name }) => name),
    ['beta'],
  );
  await flows.complete('alpha', pasted());
  assert.deepEqual(
    calls.submit.map(({ name }) => name),
    ['beta', 'alpha'],
  );
});

test('starting again replaces the flow of that server', async () => {
  const { flows, clock, query, calls } = setup();
  await flows.start('alpha');
  waitOutThrottle({ clock });
  query.mcpAuthenticate = async () => ({ ...defaultAnswer(), state: 'second-state' });
  await flows.start('alpha');
  await assert.rejects(
    flows.complete('alpha', pasted({ state: 'flow-state' })),
    isDomainError('state_mismatch'),
  );
  await flows.complete('alpha', pasted({ state: 'second-state' }));
  assert.equal(calls.submit.length, 1);
});

test('starting again also gives the attempts back', async () => {
  const { flows, clock, calls } = setup();
  await flows.start('alpha');
  for (let attempt = 1; attempt < MCP_AUTH_MAX_ATTEMPTS; attempt += 1) {
    await assert.rejects(flows.complete('alpha', 'nope'), isDomainError('bad_callback'));
  }
  waitOutThrottle({ clock });
  await flows.start('alpha');
  for (let attempt = 1; attempt < MCP_AUTH_MAX_ATTEMPTS; attempt += 1) {
    await assert.rejects(flows.complete('alpha', 'nope'), isDomainError('bad_callback'));
  }
  await flows.complete('alpha', pasted());
  assert.equal(calls.submit.length, 1);
});

test('only MAX_MCP_AUTH_FLOWS flows wait at once, and the oldest one goes first', async () => {
  const { flows, calls } = setup();
  const names = Array.from({ length: MAX_MCP_AUTH_FLOWS + 1 }, (_item, i) => `srv-${i}`);
  for (const name of names) {
    await flows.start(name);
  }
  await assert.rejects(flows.complete(names[0], pasted()), isDomainError('no_auth_flow'));
  for (const name of names.slice(1)) {
    await flows.complete(name, pasted());
  }
  assert.deepEqual(
    calls.submit.map(({ name }) => name),
    names.slice(1),
  );
});

test('clear drops every flow', async () => {
  const { flows } = setup();
  await flows.start('alpha');
  await flows.start('beta');
  flows.clear();
  await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'));
  await assert.rejects(flows.complete('beta', pasted()), isDomainError('no_auth_flow'));
});

test('canSignOut needs the clear control', () => {
  const cases = /** @type {Record<string, {query: any, can: boolean}>} */ ({
    'the control': { query: { mcpClearAuth: async () => undefined }, can: true },
    'no control': { query: {}, can: false },
    'a control that is not a function': { query: { mcpClearAuth: true }, can: false },
  });
  for (const [name, { query, can }] of Object.entries(cases)) {
    assert.equal(createAuthFlows({ query, now: () => 0 }).canSignOut(), can, name);
  }
});

test('signOut asks Claude Code to clear the server and drops its pending flow only', async () => {
  const { flows, calls } = setup();
  await flows.start('alpha');
  await flows.start('beta');
  await flows.signOut('alpha');
  assert.deepEqual(calls.clear, ['alpha']);
  await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'));
  await flows.complete('beta', pasted());
});

test('signOut is auth_unavailable without the control and auth_failed when Claude Code refuses', async () => {
  const missing = setup({ controls: false });
  await assert.rejects(missing.flows.signOut('alpha'), isDomainError('auth_unavailable'));

  const refused = setup({ clearError: new Error('keychain locked') });
  await assert.rejects(refused.flows.signOut('alpha'), (err) => {
    assert.ok(err instanceof DomainError);
    assert.equal(err.code, 'auth_failed');
    assert.equal(err.message.includes('keychain'), false);
    return true;
  });
  assert.deepEqual(refused.calls.clear, ['alpha']);
});

test('a flow cannot be completed once the submit control is gone', async () => {
  const { flows, query } = setup();
  await flows.start('alpha');
  delete query.mcpSubmitOAuthCallbackUrl;
  await assert.rejects(flows.complete('alpha', pasted()), isDomainError('no_auth_flow'));
});

/**
 * @param {import('node:test').TestContext} t
 * @param {(mcp: ReturnType<typeof createFakeAgent>['mcp']) => void} [prepare]
 */
async function startApp(t, prepare) {
  const fake = createFakeAgent();
  fake.mcp.servers = [{ name: 'alpha', status: 'needs-auth' }];
  prepare?.(fake.mcp);
  const clock = { now: 5_000_000 };
  const app = await startTestApp(t, { agent: fake.agent, now: () => clock.now });
  const session = await app.createSession();
  const auth = (/** @type {string} */ name, /** @type {string} */ suffix, json = {}) =>
    app.call({
      method: 'POST',
      path: `/api/sessions/${session.id}/mcp/${encodeURIComponent(name)}${suffix}`,
      json,
    });
  return { ...fake, ...app, clock, session, auth };
}

/** @param {{json: any}} response */
const errorCode = (response) => response.json.error.code;

test('the sign in over HTTP: start, paste, and the server is connected', async (t) => {
  const { auth, mcp, clock } = await startApp(t);
  const started = await auth('alpha', '/auth');
  assert.equal(started.status, 200);
  assert.deepEqual(started.json, {
    status: 'pending',
    authUrl: AUTH_URL,
    paste: true,
    openedOnHost: false,
    expiresAt: clock.now + MCP_AUTH_FLOW_TTL_MS,
    servers: [{ name: 'alpha', status: 'needs-auth', toolCount: 0, signIn: 'browser' }],
  });

  const done = await auth('alpha', '/auth/callback', { url: pasted() });
  assert.equal(done.status, 200);
  assert.deepEqual(done.json, { servers: [{ name: 'alpha', status: 'connected', toolCount: 0 }] });
  assert.deepEqual(mcp.calls.callback, [{ name: 'alpha', url: pasted() }]);

  const again = await auth('alpha', '/auth/callback', { url: pasted() });
  assert.equal(again.status, 409);
  assert.equal(errorCode(again), 'no_auth_flow');
});

test('a server that needs no user action is answered as authorized with the refreshed list', async (t) => {
  const { auth, mcp } = await startApp(t, (state) => {
    state.authenticateResult = { requiresUserAction: false };
  });
  mcp.servers[0].status = 'connected';
  const started = await auth('alpha', '/auth');
  assert.equal(started.status, 200);
  assert.deepEqual(started.json, {
    status: 'authorized',
    servers: [{ name: 'alpha', status: 'connected', toolCount: 0 }],
  });
});

test('a sign in without a callback to wait for answers pending with paste false', async (t) => {
  const { auth } = await startApp(t, (state) => {
    state.authenticateResult = { ...defaultAnswer(), callbackExpected: false };
  });
  const started = await auth('alpha', '/auth');
  assert.equal(started.status, 200);
  assert.equal(started.json.status, 'pending');
  assert.equal(started.json.paste, false);
  const pasteNow = await auth('alpha', '/auth/callback', { url: pasted() });
  assert.equal(errorCode(pasteNow), 'no_auth_flow');
});

test('the sign in errors keep their codes, statuses and Retry-After', async (t) => {
  const { auth, mcp, clock } = await startApp(t);
  /** @type {[string, Awaited<ReturnType<typeof auth>>][]} */
  const outcomes = [];

  mcp.authenticateResult = new Error('policy');
  outcomes.push(['auth_unavailable', await auth('alpha', '/auth')]);
  clock.now += MCP_AUTH_MIN_INTERVAL_MS;

  mcp.authenticateResult = defaultAnswer();
  await auth('alpha', '/auth');
  const throttled = await auth('alpha', '/auth');
  outcomes.push(['rate_limited', throttled]);
  assert.equal(throttled.headers['retry-after'], '2');

  outcomes.push([
    'bad_callback',
    await auth('alpha', '/auth/callback', { url: pasted({}, 'http://localhost:1/callback') }),
  ]);
  outcomes.push([
    'state_mismatch',
    await auth('alpha', '/auth/callback', { url: pasted({ state: 'other' }) }),
  ]);
  mcp.callbackError = new Error('rejected');
  outcomes.push(['auth_failed', await auth('alpha', '/auth/callback', { url: pasted() })]);
  outcomes.push(['no_auth_flow', await auth('alpha', '/auth/callback', { url: pasted() })]);
  outcomes.push(['not_found', await auth('missing', '/auth')]);
  outcomes.push(['not_found', await auth('missing', '/auth/callback', { url: pasted() })]);

  const statuses = {
    auth_unavailable: 409,
    rate_limited: 429,
    bad_callback: 400,
    state_mismatch: 400,
    auth_failed: 409,
    no_auth_flow: 409,
    not_found: 404,
  };
  for (const [code, response] of outcomes) {
    assert.equal(errorCode(response), code);
    assert.equal(response.status, statuses[/** @type {keyof typeof statuses} */ (code)], code);
  }
});

test('the sign in is auth_unavailable when Claude Code has no sign in controls', async (t) => {
  const { auth, mcp } = await startApp(t, (state) => {
    state.authControls = false;
  });
  const started = await auth('alpha', '/auth');
  assert.equal(started.status, 409);
  assert.equal(errorCode(started), 'auth_unavailable');
  assert.deepEqual(mcp.calls.authenticate, []);
  const pasteNow = await auth('alpha', '/auth/callback', { url: pasted() });
  assert.equal(errorCode(pasteNow), 'no_auth_flow');
});

test('the pasted address and its code are never logged, traced or echoed', async (t) => {
  const { auth, mcp, queries, open, session, logLines, clock } = await startApp(t);
  const stream = await open({ path: `/api/stream?session=${session.id}&trace=1` });
  queries[0].emit(assistantText({ messageId: 'm', uuid: 'u', text: 'before the sign in' }));

  /** @type {string[]} */
  const responses = [];
  const paste = async (/** @type {string} */ url) =>
    responses.push((await auth('alpha', '/auth/callback', { url })).text);

  await auth('alpha', '/auth');
  await paste(pasted({}, 'http://localhost:1/callback'));
  await paste(pasted({ state: 'other-state' }));
  await paste('not a url but with the code ' + CODE);
  mcp.callbackError = new Error(`rejected ${pasted()}`);
  await paste(pasted());
  await paste(pasted());

  clock.now += MCP_AUTH_MIN_INTERVAL_MS;
  mcp.callbackError = undefined;
  await auth('alpha', '/auth');
  await paste(pasted());

  queries[0].emit(system({ subtype: 'compact_boundary' }));
  /** @type {import('../helpers/http.js').SseFrame[]} */
  const seen = [];
  for (;;) {
    const frame = await stream.next();
    seen.push(frame);
    if (frame.event === 'trace' && frame.data.entry.title === 'system/compact_boundary') {
      break;
    }
  }
  await settle();
  seen.push(...stream.pending());

  assert.ok(seen.filter((frame) => frame.event === 'trace').length >= 2);
  assert.ok(mcp.calls.callback.length >= 2);
  assert.equal(JSON.stringify(seen).includes(CODE), false);
  assert.equal(logLines.join('\n').includes(CODE), false);
  assert.equal(responses.join('\n').includes(CODE), false);
  assert.equal(JSON.stringify(seen).includes('flow-state'), false);
  assert.equal(logLines.join('\n').includes('flow-state'), false);
});
