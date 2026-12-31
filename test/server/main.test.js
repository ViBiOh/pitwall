import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect, Server } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { consumeLoginCode, mintLoginCode } from '../../src/server/login-codes.js';
import { main } from '../../src/server/main.js';
import { readStartTime } from '../../src/server/pid-file.js';
import { statePaths } from '../../src/server/state-paths.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { request } from '../helpers/http.js';
import { makeTmpDir, makeWebRoot } from '../helpers/tmp.js';
import { waitFor } from '../helpers/wait.js';

const BANNER_END = 'login link:';
const STOP_DEADLINE_MS = 10_000;
const BIN = fileURLToPath(new URL('../../bin/pitwall.js', import.meta.url));
const LOGIN_URL_RE = /^http:\/\/127\.0\.0\.1:(\d+)\/#login=([A-Za-z0-9_-]+)\n$/;

function capture() {
  /** @type {string[]} */
  const chunks = [];
  return { write: (/** @type {string} */ text) => chunks.push(text), text: () => chunks.join('') };
}

/** @param {{XDG_STATE_HOME: string}} env */
const stateDirOf = (env) => join(env.XDG_STATE_HOME, 'pitwall');

/** @param {{XDG_STATE_HOME: string}} env */
async function readToken(env) {
  return (await readFile(join(stateDirOf(env), 'token'), 'utf8')).trim();
}

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} [extraEnv]
 */
async function setup(t, extraEnv = {}) {
  const home = await makeTmpDir(t);
  const cwd = join(home, 'project');
  await mkdir(cwd);
  /** @type {Record<string, string> & {XDG_STATE_HOME: string}} */
  const env = { HOME: home, XDG_STATE_HOME: join(home, 'state'), ...extraEnv };
  return { home, cwd, env, stdout: capture(), stderr: capture(), signals: new EventEmitter() };
}

/** @param {Awaited<ReturnType<typeof setup>>} ctx */
const freshOutput = (ctx) => ({
  ...ctx,
  stdout: capture(),
  stderr: capture(),
  signals: new EventEmitter(),
});

/**
 * Starts main and makes sure it ends with the test: a failed assertion can no longer leave a
 * listening server behind for the runner to wait on.
 * @param {import('node:test').TestContext} t
 * @param {Awaited<ReturnType<typeof setup>>} ctx
 * @param {string[]} argv
 * @param {Parameters<typeof createFakeAgent>[0]} [agentOptions]
 */
async function launch(t, ctx, argv, agentOptions) {
  const webRoot = await makeWebRoot(t);
  const fake = createFakeAgent(agentOptions);
  /** @type {number[]} */
  const exits = [];
  /** @type {number | null} */
  let result = null;
  const done = main(argv, {
    env: ctx.env,
    stdout: ctx.stdout,
    stderr: ctx.stderr,
    signals: ctx.signals,
    agent: fake.agent,
    webRoot,
    exit: (code) => exits.push(code),
  }).then((code) => {
    result = code;
    return code;
  });
  t.after(async () => {
    ctx.signals.emit('SIGINT');
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const late = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('main did not stop')), STOP_DEADLINE_MS);
    });
    try {
      await Promise.race([done, late]);
    } finally {
      clearTimeout(timer);
    }
  });
  return { ...fake, exits, done, finished: () => result };
}

/**
 * @param {import('node:test').TestContext} t
 * @param {Awaited<ReturnType<typeof setup>>} ctx
 * @param {string[]} argv
 * @param {Parameters<typeof createFakeAgent>[0]} [agentOptions]
 */
async function boot(t, ctx, argv, agentOptions) {
  const proc = await launch(t, ctx, argv, agentOptions);
  await waitFor(
    () => ctx.stdout.text().includes(BANNER_END) || proc.finished() !== null,
    'the banner',
  );
  assert.equal(proc.finished(), null, `main ended early: ${ctx.stderr.text()}`);
  return proc;
}

/**
 * @param {import('node:test').TestContext} t
 * @param {Awaited<ReturnType<typeof setup>>} ctx
 * @param {string[]} args
 * @param {Parameters<typeof createFakeAgent>[0]} [agentOptions]
 */
async function start(t, ctx, args, agentOptions) {
  const socketPath = join(ctx.home, 't.sock');
  const proc = await boot(
    t,
    ctx,
    ['--cwd', ctx.cwd, '--socket', socketPath, ...args],
    agentOptions,
  );
  const token = await readToken(ctx.env);
  return {
    ...proc,
    token,
    socketPath,
    info: async () => (await request(socketPath, { path: '/api/info', token })).json,
    async stop() {
      ctx.signals.emit('SIGINT');
      assert.equal(await proc.done, 0);
      assert.deepEqual(proc.exits, []);
    },
  };
}

/**
 * @param {Awaited<ReturnType<typeof setup>>} ctx
 * @param {string[]} [args]
 */
async function mintUrl(ctx, args = []) {
  const output = capture();
  const code = await main(['url', '--cwd', ctx.cwd, ...args], {
    env: ctx.env,
    stdout: output,
    stderr: ctx.stderr,
  });
  assert.equal(code, 0, ctx.stderr.text());
  const match = LOGIN_URL_RE.exec(output.text());
  assert.ok(match, `unexpected url output: ${output.text()}`);
  return { text: output.text(), port: Number(match[1]), code: match[2] };
}

/**
 * @param {string} socketPath
 * @param {string} code
 */
const login = (socketPath, code) =>
  request(socketPath, { method: 'POST', path: '/api/login', json: { code } });

/**
 * @param {Awaited<ReturnType<typeof setup>>} ctx
 * @param {string[]} args
 * @param {Parameters<typeof main>[1]} [deps]
 */
async function runStatus(ctx, args, deps = {}) {
  const output = capture();
  assert.equal(
    await main(['status', ...args], { env: ctx.env, stdout: output, stderr: ctx.stderr, ...deps }),
    0,
  );
  return output.text();
}

/** @returns {Promise<number>} */
async function freePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = /** @type {import('node:net').AddressInfo} */ (probe.address());
  probe.close();
  await once(probe, 'close');
  return port;
}

test('usage errors print the usage and return 2', async (t) => {
  const { env, stdout, stderr } = await setup(t);
  assert.equal(await main(['--nope'], { env, stdout, stderr }), 2);
  assert.match(stderr.text(), /Usage: pitwall/);
  assert.equal(stdout.text(), '');
});

test('a --pi-path that is not an executable file prints no usage and returns 1', async (t) => {
  const { home, env, stdout, stderr } = await setup(t);
  await writeFile(join(home, 'plain'), '');
  for (const path of [join(home, 'nope'), join(home, 'plain'), home]) {
    const err = capture();
    assert.equal(await main(['--pi-path', path], { env, stdout, stderr: err }), 1, path);
    assert.equal(err.text(), `pitwall: --pi-path ${path} is not an executable file\n`, path);
  }
  assert.equal(stdout.text(), '');
  assert.equal(stderr.text(), '');
});

test('a missing directory names its flag, prints no usage and returns 1', async (t) => {
  const { home, env, stdout, stderr } = await setup(t);
  await writeFile(join(home, 'file'), '');
  const cases = {
    'a missing root': { argv: ['--root', join(home, 'nope')], flag: '--root' },
    'a root that is a file': { argv: ['--root', join(home, 'file')], flag: '--root' },
    'a missing directory': { argv: ['--cwd', join(home, 'nope')], flag: '--cwd' },
  };
  for (const [name, { argv, flag }] of Object.entries(cases)) {
    const err = capture();
    assert.equal(await main(argv, { env, stdout, stderr: err }), 1, name);
    assert.match(err.text(), new RegExp(`^pitwall: ${flag} \\S+ is not a directory\\n$`), name);
  }
  assert.equal(stdout.text(), '');
  assert.equal(stderr.text(), '');
});

test('--cwd outside the root is a configuration error, not a usage error', async (t) => {
  const { home, cwd, env, stdout } = await setup(t);
  const err = capture();
  assert.equal(await main(['--root', cwd, '--cwd', home], { env, stdout, stderr: err }), 1);
  assert.match(err.text(), /^pitwall: --cwd \S+ is outside --root \S+\n$/);
});

test('--help and --version return 0', async (t) => {
  const { env, stdout, stderr } = await setup(t);
  assert.equal(await main(['--help'], { env, stdout, stderr }), 0);
  assert.match(stdout.text(), /Usage: pitwall/);
  const version = capture();
  assert.equal(await main(['-v'], { env, stdout: version, stderr }), 0);
  assert.match(version.text(), /^\d+\.\d+\.\d+\n$/);
});

test('url fails before the first start', async (t) => {
  const { env, cwd, stdout, stderr } = await setup(t);
  assert.equal(await main(['url', '--cwd', cwd], { env, stdout, stderr }), 1);
  assert.match(stderr.text(), /start pitwall/);
  assert.equal(stdout.text(), '');
});

test('start prints the banner, serves requests and shuts down cleanly on SIGINT', async (t) => {
  const ctx = await setup(t, { CLAUDECODE: '1', CLAUDE_CODE_MESSAGING_TOKEN: 'secret' });
  const running = await start(t, ctx, ['--url-port', '9000']);

  const lines = ctx.stdout.text().trimEnd().split('\n');
  assert.match(lines[0], /^pitwall \d+\.\d+\.\d+ · \S+$/);
  assert.equal(lines[1], `root ${ctx.home} · default directory ${ctx.cwd} · permission mode auto`);
  assert.equal(lines[2], `listening on ${running.socketPath}`);
  assert.equal(
    lines[3],
    `laptop ~/.ssh/config:  LocalForward 127.0.0.1:9000 ${running.socketPath}`,
  );
  assert.equal(
    lines[4],
    'login link: run `node bin/pitwall.js url --url-port=9000` (or `make url`)',
  );
  assert.equal(lines.length, 5);
  assert.match(running.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(ctx.stdout.text().includes(running.token), false);

  const { socketPath, token } = running;
  assert.equal((await request(socketPath, { path: '/api/info', token })).status, 200);
  assert.equal((await request(socketPath, { path: '/' })).status, 200);
  assert.match(
    ctx.stderr.text(),
    /not passing to the agent: CLAUDECODE, CLAUDE_CODE_MESSAGING_TOKEN/,
  );
  assert.equal(ctx.stderr.text().includes(token), false);
  assert.equal(ctx.stderr.text().includes('secret'), false);

  await running.stop();
  await assert.rejects(stat(socketPath), { code: 'ENOENT' });
});

test('SIGINT, SIGTERM and SIGHUP all stop the server and clean up after it', async (t) => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const ctx = await setup(t);
    const running = await start(t, ctx, []);
    const pidFile = statePaths(stateDirOf(ctx.env)).pid;
    await stat(pidFile);

    ctx.signals.emit(signal);
    assert.equal(await running.done, 0, signal);
    assert.deepEqual(running.exits, [], signal);
    await assert.rejects(stat(running.socketPath), { code: 'ENOENT' }, signal);
    await assert.rejects(stat(pidFile), { code: 'ENOENT' }, signal);
  }
});

test('a second stop signal during the stop is handled, and the listeners are gone afterwards', async (t) => {
  const ctx = await setup(t);
  const running = await start(t, ctx, []);
  ctx.signals.emit('SIGINT');
  assert.equal(ctx.signals.listenerCount('SIGINT'), 1);
  ctx.signals.emit('SIGTERM');
  assert.equal(await running.done, 0);
  assert.deepEqual(running.exits, []);
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'uncaughtException']) {
    assert.equal(ctx.signals.listenerCount(name), 0, name);
  }
});

test('the LocalForward line quotes a socket path that holds spaces', async (t) => {
  const ctx = await setup(t);
  const dir = join(ctx.home, 'my sockets');
  await mkdir(dir);
  const socketPath = join(dir, 't.sock');
  await boot(t, ctx, ['--cwd', ctx.cwd, '--socket', socketPath]);
  const lines = ctx.stdout.text().trimEnd().split('\n');
  assert.equal(lines[2], `listening on ${socketPath}`);
  assert.equal(lines[3], `laptop ~/.ssh/config:  LocalForward 127.0.0.1:33044 "${socketPath}"`);
});

test('a start removes the spent login codes that a crash left behind', async (t) => {
  const ctx = await setup(t);
  const stateDir = stateDirOf(ctx.env);
  const { code } = await mintLoginCode(stateDir);
  const folder = statePaths(stateDir).loginCodes;
  await writeFile(
    join(folder, `${'a'.repeat(64)}.0123456789abcdef.used`),
    `${Date.now() + 60_000}\n`,
  );
  const running = await start(t, ctx, []);
  assert.equal(
    (await readdir(folder)).some((name) => name.endsWith('.used')),
    false,
  );
  assert.equal(await consumeLoginCode(stateDir, code), true, 'a live code is kept');
  await running.stop();
});

test('--port serves on 127.0.0.1 and nothing listens after the stop', async (t) => {
  const ctx = await setup(t);
  const port = await freePort();
  const running = await boot(t, ctx, ['--cwd', ctx.cwd, '--port', String(port)]);

  const lines = ctx.stdout.text().trimEnd().split('\n');
  assert.equal(lines[2], `listening on 127.0.0.1:${port}`);
  assert.equal(
    lines[3],
    `laptop ~/.ssh/config, only for a browser on another machine:  LocalForward 127.0.0.1:${port} 127.0.0.1:${port}`,
  );
  assert.equal(
    lines[4],
    `login link: run \`node bin/pitwall.js url --url-port=${port}\` (or \`make url\`)`,
  );

  const token = await readToken(ctx.env);
  const answer = await fetch(`http://127.0.0.1:${port}/api/info`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(answer.status, 200);
  assert.equal(
    await runStatus(ctx, ['--port', String(port)]),
    [
      `listen 127.0.0.1:${port}`,
      `logfile ${statePaths(stateDirOf(ctx.env)).log}`,
      `pidfile ${statePaths(stateDirOf(ctx.env)).pid}`,
      `pid ${process.pid}`,
    ].join('\n') + '\n',
  );

  ctx.signals.emit('SIGINT');
  assert.equal(await running.done, 0);
  const client = connect(port, '127.0.0.1');
  const [refused] = await once(client, 'error');
  assert.equal(refused.code, 'ECONNREFUSED');
});

test('a second instance on the same socket exits 1 and leaves the first one serving', async (t) => {
  const ctx = await setup(t);
  const running = await start(t, ctx, []);
  const second = freshOutput(ctx);
  const webRoot = await makeWebRoot(t);
  const args = ['--cwd', ctx.cwd, '--socket', running.socketPath];
  assert.equal(
    await main(args, {
      env: ctx.env,
      stdout: second.stdout,
      stderr: second.stderr,
      signals: second.signals,
      agent: createFakeAgent().agent,
      webRoot,
    }),
    1,
  );
  assert.match(second.stderr.text(), /already running/);
  assert.equal(second.stdout.text(), '');
  assert.equal((await running.info()).name.length > 0, true);
  const pidFile = statePaths(stateDirOf(ctx.env)).pid;
  assert.equal(JSON.parse(await readFile(pidFile, 'utf8')).pid, process.pid);
  await running.stop();
});

test('url prints a login link for the laptop port, and its code works once', async (t) => {
  const ctx = await setup(t);
  const running = await start(t, ctx, []);
  /** @type {Record<string, {args: string[], port: number}>} */
  const cases = {
    'the default port': { args: [], port: 33044 },
    '--url-port': { args: ['--url-port', '9000'], port: 9000 },
    '--port': { args: ['--port', '9100'], port: 9100 },
  };
  for (const [name, { args, port }] of Object.entries(cases)) {
    const minted = await mintUrl(ctx, args);
    assert.equal(minted.port, port, name);
    assert.equal(minted.text.includes(running.token), false, name);
    assert.equal(minted.text.includes('#token='), false, name);
  }

  const { code } = await mintUrl(ctx);
  const first = await login(running.socketPath, code);
  assert.equal(first.status, 200);
  assert.deepEqual(first.json, { token: running.token });
  const replay = await login(running.socketPath, code);
  assert.equal(replay.status, 401);
  assert.equal(replay.text.includes(running.token), false);
  await running.stop();
});

test('a rotating start revokes the login codes and a refused one keeps them and the token', async (t) => {
  const ctx = await setup(t);
  const first = await start(t, ctx, []);
  const tokenFile = join(stateDirOf(ctx.env), 'token');
  const before = await readFile(tokenFile, 'utf8');
  const kept = await mintUrl(ctx);

  const refused = freshOutput(ctx);
  const refusedArgs = ['--cwd', ctx.cwd, '--socket', first.socketPath, '--rotate-token'];
  assert.equal(
    await main(refusedArgs, {
      env: ctx.env,
      stdout: refused.stdout,
      stderr: refused.stderr,
      signals: refused.signals,
      agent: createFakeAgent().agent,
      webRoot: await makeWebRoot(t),
    }),
    1,
  );
  assert.match(refused.stderr.text(), /already running/);
  assert.equal(await readFile(tokenFile, 'utf8'), before);
  assert.deepEqual((await login(first.socketPath, kept.code)).json, { token: first.token });

  const revoked = await mintUrl(ctx);
  await first.stop();
  const rotated = freshOutput(ctx);
  const second = await start(t, rotated, ['--rotate-token']);
  assert.notEqual(second.token, first.token);
  assert.equal((await login(second.socketPath, revoked.code)).status, 401);

  const fresh = await mintUrl(ctx);
  assert.deepEqual((await login(second.socketPath, fresh.code)).json, { token: second.token });
  await second.stop();
});

test('a start that fails after listening closes the server and keeps the login codes', async (t) => {
  /** @type {Record<string, {args: string[], blocked: 'pid' | 'token'}>} */
  const cases = {
    'the pid file path is a directory': { args: [], blocked: 'pid' },
    'the token file path is a directory': { args: ['--rotate-token'], blocked: 'token' },
  };
  for (const [name, { args, blocked }] of Object.entries(cases)) {
    const ctx = await setup(t);
    const stateDir = stateDirOf(ctx.env);
    await mkdir(statePaths(stateDir)[blocked], { recursive: true, mode: 0o700 });
    const { code } = await mintLoginCode(stateDir);
    const socketPath = join(ctx.home, 't.sock');

    const proc = await launch(t, ctx, ['--cwd', ctx.cwd, '--socket', socketPath, ...args]);
    assert.equal(await proc.done, 1, name);
    assert.match(ctx.stderr.text(), /^pitwall: \S+/m, name);
    assert.equal(ctx.stdout.text(), '', name);
    await assert.rejects(stat(socketPath), { code: 'ENOENT' }, name);
    assert.deepEqual(
      (await readdir(stateDir)).filter((file) => file.endsWith('.tmp')),
      [],
      name,
    );
    assert.equal(await consumeLoginCode(stateDir, code), true, name);
  }
});

test('a log file that cannot be opened is reported once and the server still runs', async (t) => {
  const ctx = await setup(t);
  await mkdir(statePaths(stateDirOf(ctx.env)).log, { recursive: true, mode: 0o700 });
  const running = await start(t, ctx, []);
  assert.match(ctx.stderr.text(), /warn server log file unavailable, will retry: EISDIR/);
  assert.equal((await running.info()).name.length > 0, true);
  await running.stop();
});

test('a listener error is logged and the server keeps serving', async (t) => {
  const ctx = await setup(t);
  /** @type {Server[]} */
  const servers = [];
  const listen = Server.prototype.listen;
  t.mock.method(
    Server.prototype,
    'listen',
    /** @this {Server} @param {any[]} args */
    function (...args) {
      servers.push(this);
      return Reflect.apply(listen, this, args);
    },
  );
  const running = await start(t, ctx, []);
  assert.equal(servers.length, 1);

  servers[0].emit(
    'error',
    Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }),
  );
  assert.match(
    ctx.stderr.text(),
    /error listener error, still serving: EMFILE: too many open files/,
  );
  assert.equal((await running.info()).name.length > 0, true);
  await running.stop();
});

test('an uncaught exception is logged without a stack, cleans up and exits 1', async (t) => {
  const ctx = await setup(t);
  const socketPath = join(ctx.home, 't.sock');
  const running = await boot(t, ctx, ['--cwd', ctx.cwd, '--socket', socketPath]);
  const client = connect(socketPath);
  await once(client, 'connect');
  const closed = once(client, 'close');
  ctx.signals.emit('uncaughtException', new Error('boom'));
  await waitFor(() => running.exits.length > 0, 'exit');
  await closed;
  assert.deepEqual(running.exits, [1]);
  assert.match(ctx.stderr.text(), /uncaught exception: boom/);
  assert.equal(ctx.stderr.text().includes('at '), false);
  await assert.rejects(stat(socketPath), { code: 'ENOENT' });
  ctx.signals.emit('SIGINT');
  await running.done;
});

test('two uncaught exceptions stop the server once', async (t) => {
  const ctx = await setup(t);
  const socketPath = join(ctx.home, 't.sock');
  const running = await boot(t, ctx, ['--cwd', ctx.cwd, '--socket', socketPath]);
  ctx.signals.emit('uncaughtException', new Error('first'));
  ctx.signals.emit('uncaughtException', new Error('second'));
  await waitFor(() => running.exits.length >= 2, 'both exits');
  assert.deepEqual(running.exits, [1, 1]);
  assert.equal(ctx.stderr.text().includes('shutdown failed'), false);
  await assert.rejects(stat(socketPath), { code: 'ENOENT' });
  ctx.signals.emit('SIGINT');
  await running.done;
});

test('an uncaught exception is logged without the token or the values of secret variables', async (t) => {
  const password = 'pg-pass-4f9a1c7e';
  const ctx = await setup(t, { DB_PASSWORD: password, PLAIN_SETTING: 'visible-value-1' });
  const socketPath = join(ctx.home, 't.sock');
  const running = await boot(t, ctx, ['--cwd', ctx.cwd, '--socket', socketPath, '--debug']);
  const token = await readToken(ctx.env);
  const error = new Error(`cannot reach postgres://app:${password}@db.internal/prod with ${token}`);
  ctx.signals.emit('uncaughtException', error);
  await waitFor(() => running.exits.length > 0, 'exit');
  const text = ctx.stderr.text();
  assert.match(
    text,
    /uncaught exception: cannot reach postgres:\/\/app:\[redacted\]@db\.internal\/prod with \[redacted\]/,
  );
  assert.match(text, /debug Error: cannot reach postgres:\/\/app:\[redacted\]@/);
  assert.equal(text.includes(password), false);
  assert.equal(text.includes(token), false);
  ctx.signals.emit('SIGINT');
  await running.done;
});

test('the default permission mode comes from the flag, the settings file or auto', async (t) => {
  /** @type {Record<string, {settings: object, args: string[], expected: string}>} */
  const cases = {
    'no settings': { settings: {}, args: [], expected: 'auto' },
    'settings default mode': {
      settings: { permissions: { defaultMode: 'plan' } },
      args: [],
      expected: 'plan',
    },
    'flag wins': {
      settings: { permissions: { defaultMode: 'plan' } },
      args: ['--permission-mode', 'dontAsk'],
      expected: 'dontAsk',
    },
    'bypass without the flag': {
      settings: { permissions: { defaultMode: 'bypassPermissions' } },
      args: [],
      expected: 'auto',
    },
  };
  for (const [name, { settings, args, expected }] of Object.entries(cases)) {
    const ctx = await setup(t);
    const running = await start(t, ctx, args, { settings });
    assert.equal((await running.info()).defaultPermissionMode, expected, name);
    assert.match(ctx.stdout.text(), new RegExp(`permission mode ${expected}\n`), name);
    await running.stop();
  }
});

test('the default harness reaches the page, and none is set without the flag', async (t) => {
  /** @type {Record<string, {args: string[], expected: string | null}>} */
  const cases = {
    'no flag': { args: [], expected: null },
    claude: { args: ['--default-harness', 'claude'], expected: 'claude' },
    'pi with a pi executable': {
      args: ['--default-harness', 'pi', '--pi-path', process.execPath],
      expected: 'pi',
    },
  };
  for (const [name, { args, expected }] of Object.entries(cases)) {
    const ctx = await setup(t);
    const running = await start(t, ctx, args);
    assert.equal((await running.info()).defaultHarness, expected, name);
    await running.stop();
  }
});

test('--default-harness pi without a pi refuses to start, and status still answers', async (t) => {
  const ctx = await setup(t, { PATH: '' });
  const args = ['--cwd', ctx.cwd, '--default-harness', 'pi'];
  const proc = await launch(t, ctx, args);
  assert.equal(await proc.done, 1);
  assert.equal(
    ctx.stderr.text(),
    'pitwall: --default-harness pi needs pi, install it on the PATH or give --pi-path\n',
  );
  assert.equal(ctx.stdout.text(), '');
  assert.match(await runStatus(ctx, args), /^listen /);
});

test('the server log goes to a private file that logfile prints', async (t) => {
  const ctx = await setup(t, { CLAUDECODE: '1' });
  const running = await start(t, ctx, []);
  const logfile = capture();
  assert.equal(await main(['logfile'], { env: ctx.env, stdout: logfile, stderr: ctx.stderr }), 0);
  const path = logfile.text().trim();
  assert.equal(path, statePaths(stateDirOf(ctx.env)).log);
  await running.stop();
  const text = await readFile(path, 'utf8');
  assert.match(text, /info not passing to the agent: CLAUDECODE\n/);
  assert.equal(text.includes(running.token), false);
  assert.equal(text.includes('debug'), false);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('the server keeps a pid file while it runs and status reports it', async (t) => {
  const ctx = await setup(t);
  const running = await start(t, ctx, []);
  const stateDir = stateDirOf(ctx.env);
  const pidFile = statePaths(stateDir).pid;
  const listing = [
    `listen ${running.socketPath}`,
    `logfile ${statePaths(stateDir).log}`,
    `pidfile ${pidFile}`,
  ];
  const status = (/** @type {Parameters<typeof main>[1]} */ deps = {}) =>
    runStatus(ctx, ['--socket', running.socketPath], deps);

  assert.deepEqual(JSON.parse(await readFile(pidFile, 'utf8')), {
    pid: process.pid,
    start: await readStartTime(process.pid),
    bin: BIN,
    instance: null,
  });
  assert.equal((await stat(pidFile)).mode & 0o777, 0o600);
  assert.equal(await status(), `${[...listing, `pid ${process.pid}`].join('\n')}\n`);
  assert.equal(
    await status({ startTime: async () => 'a later process' }),
    `${[...listing, `stale ${process.pid}`].join('\n')}\n`,
  );

  await running.stop();
  await assert.rejects(stat(pidFile), { code: 'ENOENT' });
  assert.equal(await status(), `${listing.join('\n')}\n`);
});

test('status trusts a pid file only when the start time, entry point and instance match', async (t) => {
  const ctx = await setup(t);
  const stateDir = stateDirOf(ctx.env);
  await mkdir(stateDir, { recursive: true });
  const started = 'boot-1/42';
  const record = (/** @type {object} */ fields = {}) =>
    `${JSON.stringify({ pid: process.pid, start: started, bin: BIN, instance: null, ...fields })}\n`;
  /** @type {Record<string, {content: string, startedAt: string | null, expected: string}>} */
  const cases = {
    'every field matches': {
      content: record(),
      startedAt: started,
      expected: `pid ${process.pid}`,
    },
    'a pid that is gone': { content: record(), startedAt: null, expected: `stale ${process.pid}` },
    'the pid of another process': {
      content: record(),
      startedAt: 'boot-1/43',
      expected: `stale ${process.pid}`,
    },
    'another entry point': {
      content: record({ bin: '/elsewhere/pitwall.js' }),
      startedAt: started,
      expected: `stale ${process.pid}`,
    },
    'another instance': {
      content: record({ instance: 'other' }),
      startedAt: started,
      expected: `stale ${process.pid}`,
    },
    'no start time recorded': {
      content: record({ start: null }),
      startedAt: started,
      expected: `stale ${process.pid}`,
    },
    'a bare pid': { content: `${process.pid}\n`, startedAt: started, expected: 'stale unreadable' },
    text: { content: 'oops', startedAt: started, expected: 'stale unreadable' },
  };
  for (const [name, { content, startedAt, expected }] of Object.entries(cases)) {
    await writeFile(statePaths(stateDir).pid, content);
    const output = await runStatus(ctx, [], { startTime: async () => startedAt });
    assert.equal(output.trimEnd().split('\n').at(-1), expected, name);
  }
});

test('the root is only a warning when it is the home directory', async (t) => {
  /** @type {Record<string, {args: (ctx: Awaited<ReturnType<typeof setup>>) => string[], warned: boolean}>} */
  const cases = {
    'the root defaults to home': { args: () => [], warned: true },
    'a narrower root': { args: (ctx) => ['--root', ctx.cwd], warned: false },
  };
  for (const [name, { args, warned }] of Object.entries(cases)) {
    const ctx = await setup(t);
    const running = await start(t, ctx, args(ctx));
    assert.equal(/warn the root is your home directory/.test(ctx.stderr.text()), warned, name);
    await running.stop();
  }
});

test('--env-deny keeps variables out of the environment Claude Code gets', async (t) => {
  const ctx = await setup(t, {
    CLAUDECODE: '1',
    DENIED_ONE: 'first-secret-value',
    DENIED_TWO: 'second-secret-value',
    KEPT: 'kept-value',
  });
  const running = await start(t, ctx, [
    '--env-deny',
    'DENIED_ONE,NOT_SET',
    '--env-deny',
    'DENIED_TWO',
  ]);
  const created = await request(running.socketPath, {
    method: 'POST',
    path: '/api/sessions',
    token: running.token,
    json: {},
  });
  assert.equal(created.status, 201);

  const childEnv = running.queries[0].options.env;
  assert.equal(childEnv.DENIED_ONE, undefined);
  assert.equal(childEnv.DENIED_TWO, undefined);
  assert.equal(childEnv.CLAUDECODE, undefined);
  assert.equal(childEnv.KEPT, 'kept-value');
  assert.match(childEnv.CLAUDE_AGENT_SDK_CLIENT_APP, /^pitwall\/\d+\.\d+\.\d+$/);
  assert.equal(ctx.env.DENIED_ONE, 'first-secret-value');
  assert.match(ctx.stderr.text(), /not passing to the agent: CLAUDECODE, DENIED_ONE, DENIED_TWO\n/);
  assert.equal(ctx.stderr.text().includes('secret-value'), false);
  await running.stop();
});

test('--project flags and the projects file become favorites, invalid ones are skipped', async (t) => {
  const ctx = await setup(t);
  const [alpha, beta, gamma] = ['alpha', 'beta', 'gamma'].map((name) => join(ctx.home, name));
  await Promise.all([alpha, beta, gamma].map((dir) => mkdir(dir)));
  await mkdir(join(ctx.home, '.config', 'pitwall'), { recursive: true });
  await writeFile(
    join(ctx.home, '.config', 'pitwall', 'projects'),
    `# favorites\n~/beta\n\n${gamma}\n/definitely/not/here\n`,
  );
  const running = await start(t, ctx, ['--project', alpha, '--project', '/tmp']);
  const { favorites, root } = await running.info();
  assert.equal(root, ctx.home);
  assert.deepEqual(favorites, [
    { label: 'alpha', path: alpha },
    { label: 'beta', path: beta },
    { label: 'gamma', path: gamma },
  ]);
  assert.match(ctx.stderr.text(), /warn skipping favorite \/tmp: not a directory inside /);
  assert.match(
    ctx.stderr.text(),
    /warn skipping favorite \/definitely\/not\/here: not a directory/,
  );
  await running.stop();
});

test('the server name and host are published', async (t) => {
  const ctx = await setup(t);
  const running = await start(t, ctx, ['--name', 'build box', '--location', 'remote']);
  const info = await running.info();
  assert.equal(info.name, 'build box');
  assert.equal(typeof info.host, 'string');
  assert.match(ctx.stdout.text(), /^pitwall \S+ · build box\n/);
  // Browsers fetch the manifest without the token
  const manifest = await request(running.socketPath, { path: '/manifest.webmanifest' });
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers['content-type'], 'application/manifest+json');
  assert.equal(manifest.json.name, 'pitwall · build box');
  assert.equal(manifest.json.icons[0].src, '/icon-remote.svg');
  await running.stop();
});

test('--instance keeps the socket, token, log and pid file of a second server apart', async (t) => {
  const ctx = await setup(t);
  const first = await start(t, ctx, []);
  const stateRoot = stateDirOf(ctx.env);
  const secondDir = join(stateRoot, 'instances', 'second');
  const secondSocket = statePaths(secondDir).socket;

  const other = freshOutput(ctx);
  const second = await boot(t, other, [
    '--cwd',
    ctx.cwd,
    '--instance',
    'second',
    '--url-port',
    '9100',
  ]);
  const lines = other.stdout.text().trimEnd().split('\n');
  assert.equal(lines[2], `listening on ${secondSocket}`);
  assert.equal(
    lines[4],
    'login link: run `node bin/pitwall.js url --instance=second --url-port=9100` (or `make url`)',
  );

  const secondToken = (await readFile(join(secondDir, 'token'), 'utf8')).trim();
  assert.notEqual(secondToken, first.token);
  assert.equal(
    (await request(secondSocket, { path: '/api/info', token: secondToken })).status,
    200,
  );
  assert.equal(
    (await request(secondSocket, { path: '/api/info', token: first.token })).status,
    401,
  );

  const minted = await mintUrl(ctx, ['--instance', 'second', '--url-port', '9100']);
  assert.equal(minted.port, 9100);
  assert.deepEqual((await login(secondSocket, minted.code)).json, { token: secondToken });
  assert.equal((await login(first.socketPath, minted.code)).status, 401);

  const logfile = capture();
  assert.equal(
    await main(['logfile', '--instance', 'second'], {
      env: ctx.env,
      stdout: logfile,
      stderr: ctx.stderr,
    }),
    0,
  );
  assert.equal(logfile.text().trim(), statePaths(secondDir).log);

  const pidRecord = JSON.parse(await readFile(statePaths(secondDir).pid, 'utf8'));
  assert.equal(pidRecord.instance, 'second');
  assert.match(
    await runStatus(ctx, ['--instance', 'second']),
    new RegExp(`^pidfile ${statePaths(secondDir).pid}\\npid ${process.pid}$`, 'm'),
  );

  other.signals.emit('SIGINT');
  assert.equal(await second.done, 0);
  assert.deepEqual(second.exits, []);
  await first.stop();
});

test('neither the banner nor the log of a debug run holds the token or a login code', async (t) => {
  const ctx = await setup(t, { CLAUDECODE: '1' });
  const running = await start(t, ctx, ['--debug', '--rotate-token']);
  const { code } = await mintUrl(ctx);
  await running.stop();
  const logText = await readFile(statePaths(stateDirOf(ctx.env)).log, 'utf8');
  for (const [name, text] of Object.entries({
    stdout: ctx.stdout.text(),
    stderr: ctx.stderr.text(),
    'log file': logText,
  })) {
    assert.equal(text.includes(running.token), false, name);
    assert.equal(text.includes('#token='), false, name);
    assert.equal(text.includes(code), false, name);
  }
});
