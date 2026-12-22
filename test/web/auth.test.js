import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { LOGIN_EXPIRED, SIGNED_OUT, createAuth, loginCodeIn } from '../../src/web/js/lib/auth.js';
import { createConnector } from '../../src/web/js/lib/connector.js';
import { STORAGE_KEYS } from '../../src/web/js/lib/storage-keys.js';
import { ApiError } from '../../src/web/js/net/api.js';
import { INFO } from './dom/state.js';

const TOKEN_KEY = STORAGE_KEYS.token;

/** @type {Map<string, string>} */
let store;
/** @type {{token: string}|Error} */
let outcome;
/** @type {string[]} */
let redeemed;
/** @type {ReturnType<typeof createAuth>} */
let auth;

beforeEach(() => {
  store = new Map();
  outcome = { token: 'long-lived' };
  redeemed = [];
  auth = createAuth({
    prefs: {
      read: (key) => store.get(key) ?? null,
      write: (key, value) => void store.set(key, value),
      remove: (key) => void store.delete(key),
    },
    redeem: async (code) => {
      redeemed.push(code);
      if (outcome instanceof Error) {
        throw outcome;
      }
      return outcome;
    },
  });
});

describe('loginCodeIn', () => {
  const cases = new Map([
    ['a bare code', ['abc123', 'abc123']],
    ['a padded code', ['  abc123\n', 'abc123']],
    ['a full link', ['http://localhost:7000/#login=abc123', 'abc123']],
    ['a link with more fragment parameters', ['http://h/#login=abc123&x=1', 'abc123']],
    ['a fragment only', ['#login=abc123', 'abc123']],
    ['a link followed by text', ['http://h/#login=abc123 and more', 'abc123']],
    ['nothing', ['', '']],
  ]);
  for (const [name, [input, want]] of cases) {
    it(name, () => assert.equal(loginCodeIn(input), want));
  }
});

describe('auth', () => {
  it('stores the token a code buys and keeps it in memory', async () => {
    assert.deepEqual(await auth.redeem('code'), { ok: true });
    assert.equal(auth.token(), 'long-lived');
    assert.equal(store.get(TOKEN_KEY), 'long-lived');
    assert.deepEqual(redeemed, ['code']);
  });

  it('asks for the link when the code is empty, without calling the server', async () => {
    const result = await auth.redeem('');
    assert.equal(result.ok, false);
    assert.deepEqual(redeemed, []);
  });

  const failures = new Map([
    ['401', [new ApiError(401, 'unauthorized', 'no'), LOGIN_EXPIRED]],
    ['invalid_code', [new ApiError(400, 'invalid_code', 'no'), LOGIN_EXPIRED]],
    ['429', [new ApiError(429, 'rate_limited', 'slow'), 'Too many attempts']],
    ['other api error', [new ApiError(500, 'internal', 'broke'), 'broke']],
    ['network failure', [new Error('offline'), 'Something went wrong']],
  ]);
  for (const [name, [err, want]] of failures) {
    it(`reports ${name}`, async () => {
      outcome = /** @type {Error} */ (err);
      const result = await auth.redeem('code');
      assert.equal(result.ok, false);
      assert.ok(/** @type {any} */ (result).message.includes(want), want);
      assert.equal(auth.token(), null);
      assert.equal(store.has(TOKEN_KEY), false);
    });
  }

  it('restores a stored token', () => {
    assert.equal(auth.restore(), false);
    store.set(TOKEN_KEY, 'stored');
    assert.equal(auth.restore(), true);
    assert.equal(auth.token(), 'stored');
  });

  it('forgets the token on sign out', async () => {
    await auth.redeem('code');
    auth.signOut();
    assert.equal(auth.token(), null);
    assert.equal(store.has(TOKEN_KEY), false);
  });

  const syncs = new Map([
    ['same', [undefined, 'same']],
    ['changed by another tab', ['other', 'changed']],
    ['removed by another tab', [null, 'removed']],
  ]);
  for (const [name, [stored, want]] of syncs) {
    it(`sync sees a token ${name}`, async () => {
      await auth.redeem('code');
      if (stored === null) {
        store.delete(TOKEN_KEY);
      } else if (stored !== undefined) {
        store.set(TOKEN_KEY, /** @type {string} */ (stored));
      }
      assert.equal(auth.sync(), want);
    });
  }
});

describe('connector', () => {
  /** @type {string[]} */
  let events;
  /** @type {() => Promise<typeof INFO>} */
  let loadInfo;
  /** @type {ReturnType<typeof createConnector>} */
  let connector;

  beforeEach(() => {
    events = [];
    loadInfo = async () => INFO;
    connector = createConnector({
      auth,
      loadInfo: () => loadInfo(),
      onReady: (info) => events.push(`ready ${info.host}`),
      onLogin: (message) => events.push(`login ${message}`),
    });
  });

  it('shows the login screen without a stored token', async () => {
    await connector.connect(null);
    assert.deepEqual(events, ['login null']);
  });

  it('loads the server with a stored token', async () => {
    store.set(TOKEN_KEY, 'stored');
    await connector.connect(null);
    assert.deepEqual(events, ['ready devbox']);
  });

  it('redeems a link and loads the server', async () => {
    await connector.connect('http://h/#login=code');
    assert.deepEqual(redeemed, ['code']);
    assert.deepEqual(events, ['ready devbox']);
    assert.equal(store.get(TOKEN_KEY), 'long-lived');
  });

  it('shows why a spent link failed', async () => {
    outcome = new ApiError(401, 'invalid_code', 'no');
    await connector.connect('code');
    assert.deepEqual(events, [`login ${LOGIN_EXPIRED}`]);
  });

  it('falls back to the token another tab stored when the link is spent', async () => {
    outcome = new ApiError(401, 'invalid_code', 'no');
    store.set(TOKEN_KEY, 'from-other-tab');
    await connector.connect('code');
    assert.deepEqual(events, ['ready devbox']);
  });

  it('signs out when the server rejects the stored token', async () => {
    store.set(TOKEN_KEY, 'revoked');
    loadInfo = async () => {
      throw new ApiError(401, 'unauthorized', 'no');
    };
    await connector.connect(null);
    assert.deepEqual(events, [`login ${SIGNED_OUT}`]);
    assert.equal(store.has(TOKEN_KEY), false);
  });

  it('keeps the token when the server is only unreachable', async () => {
    store.set(TOKEN_KEY, 'stored');
    loadInfo = async () => {
      throw new ApiError(0, 'network', 'The server did not answer');
    };
    await connector.connect(null);
    assert.deepEqual(events, ['login The server did not answer']);
    assert.equal(store.get(TOKEN_KEY), 'stored');
  });
});
