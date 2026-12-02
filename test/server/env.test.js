import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildChildEnv } from '../../src/server/env.js';

const CLAUDE_VARIABLES = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_TASK_LIST_ID',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'TMUX',
  'TMUX_PANE',
];

test('buildChildEnv strips the Claude Code variables and keeps the rest', () => {
  const input = Object.fromEntries(CLAUDE_VARIABLES.map((name) => [name, 'x']));
  Object.assign(input, { BROWSER: 'xdg-open', SSH_TTY: '/dev/pts/1', ANTHROPIC_API_KEY: 'k' });
  const { env, stripped } = buildChildEnv(input, '1.2.3');
  assert.deepEqual(stripped, CLAUDE_VARIABLES);
  for (const name of CLAUDE_VARIABLES) {
    assert.equal(name in env, false, name);
  }
  assert.equal(env.BROWSER, 'xdg-open');
  assert.equal(env.SSH_TTY, '/dev/pts/1');
  assert.equal(env.ANTHROPIC_API_KEY, 'k');
  assert.equal(env.CLAUDE_AGENT_SDK_CLIENT_APP, 'pitwall/1.2.3');
});

test('buildChildEnv asks Claude Code for session state events', () => {
  assert.equal(buildChildEnv({}, '1').env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1');
  assert.equal(
    buildChildEnv({ CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '0' }, '1').env
      .CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS,
    '1',
  );
});

test('buildChildEnv lists only the variables that were present', () => {
  const { stripped } = buildChildEnv({ CLAUDECODE: '1', HOME: '/h' }, '1');
  assert.deepEqual(stripped, ['CLAUDECODE']);
});

test('buildChildEnv does not mutate its input', () => {
  const input = { CLAUDECODE: '1' };
  buildChildEnv(input, '1');
  assert.deepEqual(input, { CLAUDECODE: '1' });
});

test('buildChildEnv leaves out the denied variables after the ones it always strips', () => {
  const input = {
    CLAUDECODE: '1',
    AWS_SECRET_ACCESS_KEY: 'secret',
    GITHUB_TOKEN: 'token',
    HOME: '/h',
  };
  const { env, stripped } = buildChildEnv(input, '1', ['GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY']);
  assert.deepEqual(stripped, ['CLAUDECODE', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY']);
  assert.equal('GITHUB_TOKEN' in env, false);
  assert.equal('AWS_SECRET_ACCESS_KEY' in env, false);
  assert.equal(env.HOME, '/h');
});

test('buildChildEnv lists a denied variable once and only when it was present', () => {
  /** @type {Record<string, {deny: string[], stripped: string[]}>} */
  const cases = {
    'not set': { deny: ['MISSING'], stripped: ['CLAUDECODE'] },
    'denied twice': { deny: ['TOKEN', 'TOKEN'], stripped: ['CLAUDECODE', 'TOKEN'] },
    'already stripped': { deny: ['CLAUDECODE', 'TOKEN'], stripped: ['CLAUDECODE', 'TOKEN'] },
    'no deny list': { deny: [], stripped: ['CLAUDECODE'] },
  };
  for (const [name, { deny, stripped }] of Object.entries(cases)) {
    const result = buildChildEnv({ CLAUDECODE: '1', TOKEN: 't' }, '1', deny);
    assert.deepEqual(result.stripped, stripped, name);
  }
});

test('buildChildEnv does not mutate its input when it denies variables', () => {
  const input = { TOKEN: 't', HOME: '/h' };
  buildChildEnv(input, '1', ['TOKEN']);
  assert.deepEqual(input, { TOKEN: 't', HOME: '/h' });
});

test('the variables the server sets itself survive a deny list', () => {
  const { env } = buildChildEnv({}, '2.0', [
    'CLAUDE_AGENT_SDK_CLIENT_APP',
    'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS',
  ]);
  assert.equal(env.CLAUDE_AGENT_SDK_CLIENT_APP, 'pitwall/2.0');
  assert.equal(env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1');
});
