import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.js';
import { PERMISSION_MODES } from '../../src/server/constants.js';
import { listenOnSocket } from '../../src/server/listen.js';
import { createFakeShell } from './fake-shell.js';
import { openSse, request } from './http.js';
import { makeTmpDir } from './tmp.js';

export function createRecordingLogger() {
  /** @type {string[]} */
  const lines = [];
  const record = (/** @type {string} */ level) => (/** @type {string} */ message) => {
    lines.push(`${level} ${message}`);
  };
  return {
    lines,
    log: {
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    },
  };
}

/**
 * A web root where one page compresses, one file is noise that no encoding shrinks and one is too
 * small to be worth compressing.
 * @param {import('node:test').TestContext} t
 * @returns {Promise<string>}
 */
export async function makeCompressibleWebRoot(t) {
  const root = await makeTmpDir(t);
  const files = {
    'index.html': `<!doctype html>${'<p>compress me</p>'.repeat(500)}`,
    'noise.js': randomBytes(4096),
    'tiny.css': 'a{}',
  };
  for (const [name, body] of Object.entries(files)) {
    await writeFile(join(root, name), body);
  }
  await writeFile(join(root, 'files.json'), JSON.stringify(Object.keys(files)));
  return root;
}

/**
 * @param {import('node:test').TestContext} t
 * @param {object} options
 * @param {import('../../src/server/sdk.js').Agent} options.agent
 * @param {Map<string, import('../../src/server/static.js').StaticFile>} [options.files]
 * @param {Record<string, unknown>} [options.config]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {() => number} [options.now]
 * @param {string} [options.dir] the project root; a new temporary directory by default
 * @param {import('../../src/server/shell.js').CreateShellRunner} [options.createShell] a fake by default, so no test spawns a shell by accident
 * @param {number} [options.unstartedIdleMs]
 */
export async function startTestApp(
  t,
  {
    agent,
    files = new Map(),
    config = {},
    env = {},
    now,
    dir: givenDir,
    createShell,
    unstartedIdleMs,
  },
) {
  const shell = createFakeShell();
  const dir = givenDir ?? (await makeTmpDir(t));
  const socketPath = join(dir, 'tunnel.sock');
  const token = randomBytes(32).toString('base64url');
  const { log, lines } = createRecordingLogger();
  const fullConfig = {
    root: dir,
    cwd: dir,
    host: 'test-host',
    name: 'test-name',
    favorites: [],
    home: dir,
    instance: null,
    stateRoot: dir,
    stateDir: dir,
    configDir: join(dir, 'config'),
    socketPath,
    port: null,
    urlPort: 33044,
    permissionMode: /** @type {import('../../src/protocol.js').PermissionMode} */ ('default'),
    permissionModes: PERMISSION_MODES.filter((mode) => mode !== 'bypassPermissions'),
    effort: /** @type {import('../../src/protocol.js').EffortLevel} */ ('medium'),
    allowBypass: false,
    rotateToken: false,
    hostBrowser: false,
    remote: null,
    restore: false,
    claudePath: null,
    debug: false,
    ...config,
  };
  const app = createApp({
    config: /** @type {any} */ (fullConfig),
    agent,
    env,
    version: '0.0.0-test',
    token,
    files,
    log,
    now,
    createShell: createShell ?? shell.createShell,
    unstartedIdleMs,
  });
  await listenOnSocket(app.server, socketPath);
  t.after(() => app.close());
  /** @param {Omit<NonNullable<Parameters<typeof request>[1]>, 'token'>} [options] */
  const call = (options) => request(socketPath, { token, ...options });
  return {
    app,
    shell,
    dir,
    config: fullConfig,
    token,
    socketPath,
    logLines: lines,
    call,
    /** @param {{path?: string, headers?: Record<string, string>}} [options] a stream that closes with the test */
    async open(options = {}) {
      const stream = await openSse(socketPath, { token, ...options });
      t.after(() => stream.close());
      return stream;
    },
    /**
     * @param {object} [json] the body of POST /api/sessions
     * @returns {Promise<import('../../src/protocol.js').SessionSummary>}
     */
    async createSession(json = {}) {
      const created = await call({ method: 'POST', path: '/api/sessions', json });
      if (created.status !== 201) {
        throw new Error(`session not created: ${created.text}`);
      }
      return created.json.session;
    },
  };
}
