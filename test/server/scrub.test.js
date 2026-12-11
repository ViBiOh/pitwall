import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SECRET_MIN_CHARS, SECRET_NAME_RE } from '../../src/server/constants.js';
import { createScrubber, REDACTED, secretValuesOf } from '../../src/server/scrub.js';

const LONG_VALUE = 'v'.repeat(SECRET_MIN_CHARS);

test('the replacement text is a fixed marker', () => {
  assert.equal(REDACTED, '[redacted]');
});

test('only variables named like a credential yield secret values', () => {
  const cases = {
    token: [{ API_TOKEN: LONG_VALUE }, [LONG_VALUE]],
    secret: [{ CLIENT_SECRET: LONG_VALUE }, [LONG_VALUE]],
    key: [{ SSH_KEY: LONG_VALUE }, [LONG_VALUE]],
    password: [{ DB_PASSWORD: LONG_VALUE }, [LONG_VALUE]],
    passwd: [{ DB_PASSWD: LONG_VALUE }, [LONG_VALUE]],
    credential: [{ AWS_CREDENTIALS: LONG_VALUE }, [LONG_VALUE]],
    auth: [{ BASIC_AUTH: LONG_VALUE }, [LONG_VALUE]],
    'lower case name': [{ github_token: LONG_VALUE }, [LONG_VALUE]],
    'mixed case name': [{ MyApiKey: LONG_VALUE }, [LONG_VALUE]],
    'a name that says nothing': [{ PATH: LONG_VALUE, HOME: LONG_VALUE, USER: LONG_VALUE }, []],
    'a value that is too short': [{ API_TOKEN: 'v'.repeat(SECRET_MIN_CHARS - 1) }, []],
    'a value of the minimum length': [
      { API_TOKEN: 'v'.repeat(SECRET_MIN_CHARS) },
      ['v'.repeat(SECRET_MIN_CHARS)],
    ],
    'an unset variable': [{ API_TOKEN: undefined }, []],
    'an empty value': [{ API_TOKEN: '' }, []],
    'no variables': [{}, []],
    'the order of the environment': [
      { B_TOKEN: 'bbbbbbbb', PATH: 'pppppppp', A_TOKEN: 'aaaaaaaa' },
      ['bbbbbbbb', 'aaaaaaaa'],
    ],
  };
  for (const [name, [env, expected]] of Object.entries(cases)) {
    assert.deepEqual(
      secretValuesOf(/** @type {Record<string, string | undefined>} */ (env)),
      expected,
      name,
    );
  }
});

test('exact secret values are replaced wherever they appear', () => {
  const cases = {
    'one occurrence': [['hunter2-secret'], 'pw is hunter2-secret ok', `pw is ${REDACTED} ok`],
    'every occurrence': [
      ['hunter2-secret'],
      'hunter2-secret hunter2-secret',
      `${REDACTED} ${REDACTED}`,
    ],
    'inside a longer word': [['hunter2-secret'], 'xhunter2-secretx', `x${REDACTED}x`],
    'several secrets': [
      ['first-secret', 'second-secret'],
      'second-secret then first-secret',
      `${REDACTED} then ${REDACTED}`,
    ],
    'the same secret listed twice': [['dup-secret-1', 'dup-secret-1'], 'dup-secret-1', REDACTED],
    'an empty secret is ignored': [[''], 'nothing to hide', 'nothing to hide'],
    'no secrets': [[], 'nothing to hide', 'nothing to hide'],
    'characters that mean something to a regex': [
      ['a+b(c)*d[e].f'],
      'x a+b(c)*d[e].f y',
      `x ${REDACTED} y`,
    ],
    'a lookalike is left alone': [['a+b(c)*d[e].f'], 'aab(c)*d[e].f', 'aab(c)*d[e].f'],
    'a dollar sign in the secret': [['pa$&ss-word'], 'pa$&ss-word', REDACTED],
    'an empty text': [['some-secret'], '', ''],
  };
  for (const [name, [secrets, text, expected]] of Object.entries(cases)) {
    assert.equal(
      createScrubber(/** @type {string[]} */ (secrets))(/** @type {string} */ (text)),
      expected,
      name,
    );
  }
});

/**
 * @param {string} prefix
 * @param {number} length
 * @param {string} [fill]
 */
const token = (prefix, length, fill = 'a') => `${prefix}${fill.repeat(length)}`;

test('credentials are recognized by their shape, whatever variable they came from', () => {
  const cases = {
    'anthropic key': [token('sk-ant-', 10), true],
    'anthropic key with the usual characters': ['sk-ant-api03-AbC_dE-fGhIjKlMnOp', true],
    'anthropic key that is too short': [token('sk-ant-', 9), false],
    'github personal': [token('ghp_', 20), true],
    'github user': [token('ghu_', 20), true],
    'github oauth': [token('gho_', 20), true],
    'github server': [token('ghs_', 20), true],
    'github refresh': [token('ghr_', 20), true],
    'github token that is too short': [token('ghp_', 19), false],
    'github unknown kind': [token('ghx_', 20), false],
    'github fine grained': [token('github_pat_', 20, 'A_1'), true],
    'github fine grained that is too short': [token('github_pat_', 19), false],
    'slack bot': [token('xoxb-', 10), true],
    'slack app': [token('xoxa-', 10), true],
    'slack user': [token('xoxp-', 10), true],
    'slack refresh': [token('xoxr-', 10), true],
    'slack session': [token('xoxs-', 10), true],
    'slack unknown kind': [token('xoxz-', 10), false],
    'slack token with dashes': ['xoxb-1234-5678-abcdefgh', true],
    'aws access key id': [token('AKIA', 16, 'A'), true],
    'aws key id with digits': ['AKIA1234567890ABCDEF', true],
    'aws key id in lower case': [token('akia', 16, 'a'), false],
    'aws key id that is too short': [token('AKIA', 15, 'A'), false],
    jwt: ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl-_', true],
    'jwt without a payload': ['eyJhbGciOiJIUzI1NiJ9.notapayload.sig', false],
    'bearer header': ['Bearer abcdefghijklmnop1234', true],
    'bearer in lower case': ['bearer abcdefghijklmnop1234', true],
    'bearer with every allowed character': ['Bearer aB1._~+/=-aB1._~+/=-', true],
    'bearer with several spaces': ['Bearer    abcdefghijklmnop1234', true],
    'bearer that is too short': ['Bearer abcdefghijklmno', false],
    'bearer with nothing after it': ['Bearer', false],
  };
  const scrub = createScrubber([]);
  for (const [name, [text, hidden]] of Object.entries(cases)) {
    assert.equal(scrub(/** @type {string} */ (text)) === REDACTED, hidden, name);
    assert.equal(scrub(/** @type {string} */ (text)) === text, !hidden, name);
  }
});

test('the text around a credential is kept, and every credential in it is replaced', () => {
  const scrub = createScrubber([]);
  const ghp = token('ghp_', 36);
  const anthropic = 'sk-ant-api03-abcdefghijklmnop';
  assert.equal(scrub(`before ${ghp} after`), `before ${REDACTED} after`);
  assert.equal(
    scrub(`Authorization: Bearer abcdefghijklmnop1234, key=${anthropic}, again ${ghp}`),
    `Authorization: ${REDACTED}, key=${REDACTED}, again ${REDACTED}`,
  );
  assert.equal(
    scrub('Error: spawn ENOENT at /usr/bin/claude'),
    'Error: spawn ENOENT at /usr/bin/claude',
  );
});

test('a value that is both listed and shaped like a credential is replaced once', () => {
  const value = token('ghp_', 36);
  assert.equal(createScrubber([value])(`token ${value}`), `token ${REDACTED}`);
});

test('a scrubber gives the same answer every time it is used', () => {
  const scrub = createScrubber(['listed-secret']);
  const text = `x ${token('ghp_', 36)} listed-secret ${token('AKIA', 16, 'A')}`;
  const first = scrub(text);
  assert.equal(first, `x ${REDACTED} ${REDACTED} ${REDACTED}`);
  assert.equal(scrub(text), first);
  assert.equal(scrub(text), first);
});

test('names that hold a credential match, names that only look like one do not', () => {
  const cases = {
    GITHUB_TOKEN: true,
    OPENAI_API_KEY: true,
    APIKEY: true,
    MY_AUTH_TOKEN: true,
    AUTH: true,
    BASIC_AUTH: true,
    AUTHORIZATION: true,
    HTTP_AUTHORIZATION: true,
    DB_PASSWORD: true,
    AWS_CREDENTIALS: true,
    GIT_AUTHOR_KEY: true,
    GIT_AUTHOR_NAME: false,
    GIT_AUTHOR_EMAIL: false,
    GIT_COMMITTER_NAME: false,
    XAUTHORITY: false,
    SSH_AUTH_SOCK: false,
    PATH: false,
    HOME: false,
  };
  for (const [name, expected] of Object.entries(cases)) {
    assert.equal(SECRET_NAME_RE.test(name), expected, name);
  }
});
