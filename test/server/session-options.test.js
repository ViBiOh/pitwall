import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildChildEnv } from '../../src/server/env.js';
import { buildQueryOptions } from '../../src/server/session-options.js';
import { CONFIG_DIR, ROOT_DIR, STATE_DIR, WORK_DIR } from '../helpers/manager.js';

const SESSION_ID = '33333333-3333-4333-8333-333333333333';

const broker = {
  canUseTool: async () => ({ behavior: /** @type {const} */ ('deny'), message: '' }),
  onElicitation: async () => ({ action: /** @type {const} */ ('decline') }),
  onPreToolUse: async () => ({}),
  onPermissionDenied: async () => ({}),
};

/** @param {Partial<Parameters<typeof buildQueryOptions>[0]>} [overrides] */
function build(overrides = {}) {
  return /** @type {Record<string, any>} */ (
    buildQueryOptions({
      sessionId: SESSION_ID,
      resume: false,
      cwd: WORK_DIR,
      env: {},
      config: {
        home: ROOT_DIR,
        stateRoot: STATE_DIR,
        configDir: CONFIG_DIR,
        socketPath: null,
        allowBypass: false,
        claudePath: null,
      },
      permissionMode: 'default',
      effort: 'medium',
      broker,
      stderr: () => {},
      ...overrides,
    })
  );
}

test('the options of a new session start Claude Code as pitwall needs it', () => {
  const { env } = buildChildEnv(
    { BROWSER: 'xdg-open', CLAUDECODE: '1', CLAUDE_CODE_MESSAGING_TOKEN: 's' },
    '9',
  );
  const options = build({ env });
  assert.deepEqual(
    {
      ...options,
      canUseTool: typeof options.canUseTool,
      onElicitation: typeof options.onElicitation,
      stderr: typeof options.stderr,
      hooks: Object.fromEntries(
        Object.entries(options.hooks).map(([event, matchers]) => [
          event,
          /** @type {any[]} */ (matchers).map(({ hooks, timeout }) => [hooks.length, timeout]),
        ]),
      ),
    },
    {
      cwd: WORK_DIR,
      env,
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      includePartialMessages: true,
      includeHookEvents: true,
      agentProgressSummaries: true,
      permissionMode: 'default',
      effort: 'medium',
      allowDangerouslySkipPermissions: false,
      sandbox: { filesystem: { denyRead: [STATE_DIR] } },
      canUseTool: 'function',
      onElicitation: 'function',
      stderr: 'function',
      hooks: { PreToolUse: [[1, undefined]], PermissionDenied: [[1, 3600]] },
      sessionId: SESSION_ID,
      disallowedTools: [
        `Read(/${STATE_DIR}/**)`,
        `Edit(/${STATE_DIR}/**)`,
        `Write(/${STATE_DIR}/**)`,
        `NotebookEdit(/${STATE_DIR}/**)`,
        `Edit(/${CONFIG_DIR}/**)`,
        `Write(/${CONFIG_DIR}/**)`,
        `NotebookEdit(/${CONFIG_DIR}/**)`,
        `Bash(*${STATE_DIR}*)`,
        `Bash(*~/state*)`,
        `Bash(*$HOME/state*)`,
        `Bash(*\${HOME}/state*)`,
        `Bash(*${CONFIG_DIR}*)`,
        `Bash(*~/config*)`,
        `Bash(*$HOME/config*)`,
        `Bash(*\${HOME}/config*)`,
        'Bash(*pitwall.sh*)',
        'Bash(*bin/pitwall.js*)',
      ],
    },
  );
  assert.equal(options.env.BROWSER, 'xdg-open');
  assert.equal(options.env.CLAUDECODE, undefined);
  assert.equal(options.env.CLAUDE_CODE_MESSAGING_TOKEN, undefined);
  assert.equal(options.env.CLAUDE_AGENT_SDK_CLIENT_APP, 'pitwall/9');
});

test('the options carry the broker callbacks and the stderr handler as given', () => {
  /** @type {string[]} */
  const calls = [];
  const options = build({ stderr: (data) => calls.push(data) });
  options.stderr('boom');
  assert.deepEqual(calls, ['boom']);
  assert.equal(options.canUseTool, broker.canUseTool);
  assert.equal(options.onElicitation, broker.onElicitation);
  assert.deepEqual(options.hooks.PreToolUse[0].hooks, [broker.onPreToolUse]);
  assert.deepEqual(options.hooks.PermissionDenied[0].hooks, [broker.onPermissionDenied]);
});

test('a resumed session passes resume instead of sessionId, and the config sets the flags', () => {
  /** @type {Record<string, {overrides: Parameters<typeof build>[0], resume?: string, sessionId?: string, bypass: boolean, path?: string}>} */
  const cases = {
    'a new session': { overrides: {}, sessionId: SESSION_ID, bypass: false },
    'a resumed session': { overrides: { resume: true }, resume: SESSION_ID, bypass: false },
    'bypass allowed and a binary path': {
      overrides: {
        config: {
          home: ROOT_DIR,
          stateRoot: STATE_DIR,
          configDir: CONFIG_DIR,
          socketPath: null,
          allowBypass: true,
          claudePath: '/bin/claude',
        },
      },
      sessionId: SESSION_ID,
      bypass: true,
      path: '/bin/claude',
    },
  };
  for (const [name, { overrides, resume, sessionId, bypass, path }] of Object.entries(cases)) {
    const options = build(overrides);
    assert.equal(options.resume, resume, name);
    assert.equal(options.sessionId, sessionId, name);
    assert.equal(options.allowDangerouslySkipPermissions, bypass, name);
    assert.equal(options.pathToClaudeCodeExecutable, path, name);
  }
});
