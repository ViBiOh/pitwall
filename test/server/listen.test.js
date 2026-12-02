import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { statSync } from 'node:fs';
import { chmod, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { ensurePrivateDir, listenOnPort, listenOnSocket } from '../../src/server/listen.js';
import { makeTmpDir } from '../helpers/tmp.js';

/** @param {import('node:http').Server} server */
const close = (server) => new Promise((resolve) => server.close(resolve));

test('the socket is created with mode 0600 and removed when the server closes', async (t) => {
  const dir = await makeTmpDir(t);
  const path = join(dir, 's.sock');
  const server = createServer();
  assert.equal(await listenOnSocket(server, path), undefined);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await close(server);
  await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('ensurePrivateDir sets 0700 on every directory it creates and leaves existing parents alone', async (t) => {
  const dir = await makeTmpDir(t);
  await chmod(dir, 0o755);
  const cases = {
    'instance directory under a missing instances directory': {
      path: ['a', 'instances', 'x'],
      created: [['a'], ['a', 'instances'], ['a', 'instances', 'x']],
    },
    'a single new directory': { path: ['solo'], created: [['solo']] },
  };
  for (const [name, { path, created }] of Object.entries(cases)) {
    await ensurePrivateDir(join(dir, ...path));
    for (const parts of created) {
      assert.equal((await stat(join(dir, ...parts))).mode & 0o777, 0o700, `${name}: ${parts}`);
    }
  }
  assert.equal((await stat(dir)).mode & 0o777, 0o755);
});

test('ensurePrivateDir leaves loose parents that already existed as they are', async (t) => {
  const dir = await makeTmpDir(t);
  const parent = join(dir, 'parent');
  await ensurePrivateDir(parent);
  await chmod(parent, 0o755);
  await ensurePrivateDir(join(parent, 'child'));
  assert.equal((await stat(parent)).mode & 0o777, 0o755);
  assert.equal((await stat(join(parent, 'child'))).mode & 0o777, 0o700);
});

test('ensurePrivateDir refuses a path that is a file', async (t) => {
  const dir = await makeTmpDir(t);
  const file = join(dir, 'file');
  await writeFile(file, 'x');
  await assert.rejects(ensurePrivateDir(file), { code: 'EEXIST' });
});

test('ensurePrivateDir creates a 0700 directory and tightens a loose one', async (t) => {
  const dir = await makeTmpDir(t);
  const state = join(dir, 'state');
  await ensurePrivateDir(state);
  assert.equal((await stat(state)).mode & 0o777, 0o700);
  await chmod(state, 0o755);
  const warnings = /** @type {string[]} */ ([]);
  await ensurePrivateDir(state, { warn: (message) => warnings.push(message) });
  assert.equal((await stat(state)).mode & 0o777, 0o700);
  assert.equal(warnings.length, 1);
});

test('a custom socket parent is never chmodded', async (t) => {
  const dir = await makeTmpDir(t);
  await chmod(dir, 0o750);
  const server = createServer();
  await listenOnSocket(server, join(dir, 's.sock'));
  assert.equal((await stat(dir)).mode & 0o777, 0o750);
  await close(server);
});

test('a group or world writable socket parent is refused unless sticky', async (t) => {
  const dir = await makeTmpDir(t);
  await chmod(dir, 0o777);
  await assert.rejects(
    listenOnSocket(createServer(), join(dir, 's.sock')),
    /writable by other users/,
  );
  await chmod(dir, 0o1777);
  const server = createServer();
  await listenOnSocket(server, join(dir, 's.sock'));
  await close(server);
});

test('a missing socket parent is an error', async (t) => {
  const dir = await makeTmpDir(t);
  await assert.rejects(listenOnSocket(createServer(), join(dir, 'missing', 's.sock')), {
    code: 'ENOENT',
  });
});

const LISTEN_AND_WAIT = `
  require('node:net').createServer().listen(process.argv[1], () => console.log('ready'));
`;

test('a stale socket is replaced', async (t) => {
  const dir = await makeTmpDir(t);
  const path = join(dir, 's.sock');
  const child = spawn(process.execPath, ['-e', LISTEN_AND_WAIT, path], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await once(child.stdout, 'data');
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal((await stat(path)).isSocket(), true);

  const server = createServer();
  await listenOnSocket(server, path);
  assert.equal((await stat(path)).isSocket(), true);
  await close(server);
});

test('a live socket is refused', async (t) => {
  const dir = await makeTmpDir(t);
  const path = join(dir, 's.sock');
  const first = createServer();
  await listenOnSocket(first, path);
  t.after(() => close(first));
  await assert.rejects(listenOnSocket(createServer(), path), /already running/);
});

test('a path that is not a socket is refused and left alone', async (t) => {
  const dir = await makeTmpDir(t);
  const path = join(dir, 'regular');
  await writeFile(path, 'keep');
  await assert.rejects(listenOnSocket(createServer(), path), /not a socket/);
  assert.equal((await stat(path)).isFile(), true);
});

/**
 * @param {string} dir
 * @param {number} bytes
 */
const socketPathOfLength = (dir, bytes) => join(dir, 'a'.repeat(bytes - dir.length - 1));

test('an over-long socket path is refused', async (t) => {
  const dir = await makeTmpDir(t);
  const path = join(dir, 'a'.repeat(120), 's.sock');
  await assert.rejects(listenOnSocket(createServer(), path), /longer than 107 bytes/);
});

test('the socket path limit leaves room for the terminating NUL of sun_path', async (t) => {
  const dir = await makeTmpDir(t);
  // Binding a path the host itself cannot hold would fail whatever the platform argument says
  const hostLimit = process.platform === 'darwin' ? 103 : 107;
  const cases = {
    'darwin, one byte too long': {
      platform: 'darwin',
      bytes: 104,
      refused: /longer than 103 bytes/,
    },
    'darwin, at the limit': { platform: 'darwin', bytes: 103, refused: null },
    'linux, above the darwin limit': { platform: 'linux', bytes: 104, refused: null },
    'linux, at the limit': { platform: 'linux', bytes: 107, refused: null },
    'linux, one byte too long': { platform: 'linux', bytes: 108, refused: /longer than 107 bytes/ },
    'other platform, at the limit': { platform: 'freebsd', bytes: 107, refused: null },
    'other platform, one byte too long': {
      platform: 'freebsd',
      bytes: 108,
      refused: /longer than 107 bytes/,
    },
  };
  for (const [name, { platform, bytes, refused }] of Object.entries(cases)) {
    const path = socketPathOfLength(dir, bytes);
    assert.equal(Buffer.byteLength(path), bytes, name);
    const server = createServer();
    if (refused) {
      await assert.rejects(listenOnSocket(server, path, { platform }), refused, name);
    } else if (bytes <= hostLimit) {
      await listenOnSocket(server, path, { platform });
      await close(server);
    }
  }
});

test('the socket is bound without group and other access whatever the umask, which is restored', async (t) => {
  const dir = await makeTmpDir(t);
  const path = join(dir, 's.sock');
  const server = createServer();
  const realListen = server.listen.bind(server);
  /** @type {number | undefined} */
  let modeAtBind;
  server.listen = /** @type {any} */ (
    (/** @type {any[]} */ ...args) => {
      const result = realListen(...args);
      modeAtBind = statSync(path).mode & 0o777;
      return result;
    }
  );
  const before = process.umask(0o000);
  t.after(() => process.umask(before));
  await listenOnSocket(server, path);
  assert.equal(modeAtBind, 0o600);
  assert.equal(process.umask(0o000), 0o000);
  await close(server);
});

test('TCP mode binds the loopback interface only', async () => {
  const server = createServer();
  await listenOnPort(server, 0);
  assert.equal(/** @type {any} */ (server.address()).address, '127.0.0.1');
  await close(server);
});
