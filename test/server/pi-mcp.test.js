import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPiMcp, parseMcpStatus } from '../../src/server/pi-mcp.js';
import { isDomainError } from '../helpers/errors.js';
import { settle } from '../helpers/wait.js';

/** @typedef {Record<string, any>} PiRecord */

const MCP_COMMAND = { name: 'mcp', sourceInfo: { source: 'builtin', path: 'builtin:mcp' } };
const STATUS =
  'datadog: connected, 45 tools (codemode)\nslack: needs sign-in, run /mcp login slack (direct)';
const AUTH_URL =
  'https://auth.example/authorize?state=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A4567%2Fcallback';
const REDIRECT = 'http://127.0.0.1:4567/callback?code=secret&state=abc';
const WAITING =
  'Waiting for sign-in to "slack". If the browser cannot reach this machine, paste the URL it was redirected to.';

/**
 * @param {string} message
 * @param {string} [notifyType]
 */
const notify = (message, notifyType = 'info') => ({
  type: 'extension_ui_request',
  id: `n-${message.length}`,
  method: 'notify',
  message,
  notifyType,
});

/**
 * A pi that runs `/mcp` commands as its built in MCP does outside its terminal UI. A command
 * shows its records through `show`, which keeps those the panel does not claim.
 * @param {{native?: boolean}} [options]
 */
function fakePi({ native = true } = {}) {
  /** @type {PiRecord[]} */
  const requests = [];
  /** @type {PiRecord[]} */
  const sent = [];
  /** @type {PiRecord[]} */
  const shown = [];
  /** @type {Map<string, (response: PiRecord) => void>} */
  const dialogs = new Map();
  /** @type {Record<string, (args: string[]) => Promise<void> | void>} */
  const commands = {
    status: () => show(notify(STATUS)),
    reconnect: ([name]) =>
      show(notify(`Reconnected to MCP server "${name}" (connected, 3 tools).`)),
  };

  /** @param {PiRecord} record */
  function show(record) {
    if (!piMcp.claim(record)) {
      shown.push(record);
    }
  }

  /**
   * @param {string} dialogId
   * @param {string} title
   * @returns {Promise<PiRecord>} the answer
   */
  function ask(dialogId, title) {
    return new Promise((resolve) => {
      dialogs.set(dialogId, resolve);
      show({ type: 'extension_ui_request', id: dialogId, method: 'input', title });
    });
  }

  const piMcp = createPiMcp({
    request: async (command) => {
      requests.push(command);
      if (command.type === 'get_commands') {
        return { commands: native ? [MCP_COMMAND] : [{ name: 'other' }] };
      }
      const [, action = 'status', ...args] = String(command.message).split(' ');
      await commands[action](args);
      return { disposition: 'handled' };
    },
    send: (record) => {
      sent.push(record);
      dialogs.get(String(record.id))?.(record);
    },
  });
  return { piMcp, requests, sent, shown, commands, show, ask };
}

/** @param {PiRecord[]} requests */
const prompts = (requests) =>
  requests.filter((command) => command.type === 'prompt').map((command) => command.message);

test('the status text of /mcp becomes one status per server', () => {
  /** @type {Record<string, {text: string, servers: unknown[]}>} */
  const cases = {
    'every state': {
      text: [
        'datadog: connected, 45 tools (codemode)',
        'slack: needs sign-in, run /mcp login slack (direct)',
        'off: disabled (codemode)',
        'new: starting (codemode)',
        'slow: connecting (deferred)',
        'idle: disconnected, reconnects on next call (codemode)',
        'gone: closed (codemode)',
        'db: failed (codemode)',
      ].join('\n'),
      servers: [
        { name: 'datadog', status: 'connected', toolCount: 45 },
        { name: 'slack', status: 'needs-auth', toolCount: 0 },
        { name: 'off', status: 'disabled', toolCount: 0 },
        { name: 'new', status: 'pending', toolCount: 0 },
        { name: 'slow', status: 'pending', toolCount: 0 },
        { name: 'idle', status: 'pending', toolCount: 0 },
        { name: 'gone', status: 'pending', toolCount: 0 },
        { name: 'db', status: 'failed', toolCount: 0 },
      ],
    },
    'an error below its server': {
      text: 'db: failed (codemode)\n    spawn ENOENT\n    see the log\nweb: connected, 0 tools (direct)',
      servers: [
        { name: 'db', status: 'failed', toolCount: 0, error: 'spawn ENOENT\nsee the log' },
        { name: 'web', status: 'connected', toolCount: 0 },
      ],
    },
    'a name holding a colon': {
      text: 'a: b: connected, 2 tools (codemode)',
      servers: [{ name: 'a: b', status: 'connected', toolCount: 2 }],
    },
    'configuration errors and overrides': {
      text: 'config error: bad entry\n    not a server\noverridden: x by y\nweb: connected, 1 tools (direct)',
      servers: [{ name: 'web', status: 'connected', toolCount: 1 }],
    },
    'no server': {
      text: 'No MCP servers configured. Add them to /home/u/.pi/agent/mcp.json or .pi/mcp.json.',
      servers: [],
    },
  };
  for (const [name, { text, servers }] of Object.entries(cases)) {
    assert.deepEqual(parseMcpStatus(text), servers, name);
  }
});

test('the status runs /mcp and keeps its answer out of the transcript', async () => {
  const fake = fakePi();
  fake.commands.status = () => {
    fake.show(notify('Something else went wrong', 'warning'));
    fake.show(notify(STATUS));
  };
  const [first, second] = await Promise.all([
    fake.piMcp.query.mcpServerStatus(),
    fake.piMcp.query.mcpServerStatus(),
  ]);
  assert.deepEqual(first, [
    { name: 'datadog', status: 'connected', toolCount: 45 },
    { name: 'slack', status: 'needs-auth', toolCount: 0 },
  ]);
  assert.equal(second, first);
  assert.deepEqual(prompts(fake.requests), ['/mcp']);
  assert.deepEqual(
    fake.shown.map((record) => record.message),
    ['Something else went wrong'],
  );
  assert.equal(fake.piMcp.claim(notify(STATUS)), false);
});

test('a pi without its built in MCP lists no server and is never sent /mcp', async () => {
  const fake = fakePi({ native: false });
  assert.deepEqual(await fake.piMcp.query.mcpServerStatus(), []);
  await assert.rejects(fake.piMcp.query.reconnectMcpServer('db'));
  await assert.rejects(fake.piMcp.query.mcpAuthenticate?.('db') ?? Promise.resolve());
  assert.deepEqual(prompts(fake.requests), []);
});

test('a reconnect runs /mcp reconnect and keeps its answer out of the transcript', async () => {
  const fake = fakePi();
  await fake.piMcp.query.reconnectMcpServer('datadog');
  assert.deepEqual(prompts(fake.requests), ['/mcp reconnect datadog']);
  assert.deepEqual(fake.shown, []);
  await assert.rejects(
    fake.piMcp.query.reconnectMcpServer('my server'),
    isDomainError('bad_request'),
  );
});

test('a sign in shows its address, then gives pi the address the browser ended on', async () => {
  const fake = fakePi();
  /** @type {PiRecord | null} */
  let answer = null;
  fake.commands.login = async ([name]) => {
    fake.show(notify(`Sign in to MCP server "${name}" in your browser:\n${AUTH_URL}`));
    answer = await fake.ask('d1', WAITING);
    fake.show(notify(`Signed in to MCP server "${name}" (12 tools).`));
  };
  const query = fake.piMcp.query;
  assert.deepEqual(await query.mcpAuthenticate?.('slack'), {
    authUrl: AUTH_URL,
    requiresUserAction: true,
    callbackExpected: true,
  });
  await query.mcpSubmitOAuthCallbackUrl?.('slack', REDIRECT);
  assert.deepEqual(answer, { type: 'extension_ui_response', id: 'd1', value: REDIRECT });
  assert.deepEqual(prompts(fake.requests), ['/mcp login slack']);
  assert.deepEqual(fake.shown, []);
  await assert.rejects(query.mcpSubmitOAuthCallbackUrl?.('slack', REDIRECT) ?? Promise.resolve());
});

test('a sign in that pi ends without asking', async () => {
  /** @type {Record<string, {messages: string[], signedIn: boolean, shown: string[]}>} */
  const cases = {
    'already authorized': {
      messages: ['Signed in to MCP server "slack" (12 tools).'],
      signedIn: true,
      shown: [],
    },
    'a server without OAuth': {
      messages: [
        'No enabled MCP server uses OAuth. Only HTTP servers without an Authorization header do.',
      ],
      signedIn: false,
      shown: [
        'No enabled MCP server uses OAuth. Only HTTP servers without an Authorization header do.',
      ],
    },
  };
  for (const [name, { messages, signedIn, shown }] of Object.entries(cases)) {
    const fake = fakePi();
    fake.commands.login = () => {
      for (const message of messages) {
        fake.show(notify(message, signedIn ? 'info' : 'error'));
      }
    };
    const started = fake.piMcp.query.mcpAuthenticate?.('slack') ?? Promise.resolve();
    if (signedIn) {
      assert.deepEqual(await started, { requiresUserAction: false }, name);
    } else {
      await assert.rejects(started, name);
    }
    assert.deepEqual(
      fake.shown.map((record) => record.message),
      shown,
      name,
    );
  }
});

test('a sign in pi finishes on its own, or fails, after asking', async () => {
  /** @type {Record<string, {ending: string, signedIn: boolean}>} */
  const cases = {
    'the browser reached pi on the host': {
      ending: 'Signed in to MCP server "slack" (12 tools).',
      signedIn: true,
    },
    'pi refused the address': { ending: 'The token exchange failed', signedIn: false },
  };
  for (const [name, { ending, signedIn }] of Object.entries(cases)) {
    const fake = fakePi();
    fake.commands.login = async ([server]) => {
      fake.show(notify(`Sign in to MCP server "${server}" in your browser:\n${AUTH_URL}`));
      await fake.ask('d1', WAITING);
      fake.show(notify(ending, signedIn ? 'info' : 'error'));
    };
    await fake.piMcp.query.mcpAuthenticate?.('slack');
    const finished = fake.piMcp.query.mcpSubmitOAuthCallbackUrl?.('slack', REDIRECT);
    if (signedIn) {
      await finished;
    } else {
      await assert.rejects(finished ?? Promise.resolve(), name);
    }
    assert.deepEqual(
      fake.shown.map((record) => record.message),
      signedIn ? [] : [ending],
      name,
    );
  }
});

test('a new sign in, or the end of the session, cancels the one pi waits on', async () => {
  const fake = fakePi();
  let asked = 0;
  fake.commands.login = async ([server]) => {
    asked += 1;
    fake.show(notify(`Sign in to MCP server "${server}" in your browser:\n${AUTH_URL}`));
    const answer = await fake.ask(`d${asked}`, WAITING);
    if (answer.cancelled === true) {
      fake.show(notify('Sign-in cancelled.'));
    }
  };
  const query = fake.piMcp.query;
  await query.mcpAuthenticate?.('slack');
  await query.mcpAuthenticate?.('slack');
  fake.piMcp.close();
  await settle();
  assert.deepEqual(fake.sent, [
    { type: 'extension_ui_response', id: 'd1', cancelled: true },
    { type: 'extension_ui_response', id: 'd2', cancelled: true },
  ]);
  assert.deepEqual(fake.shown, []);
});
