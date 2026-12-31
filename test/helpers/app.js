import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.js';
import { PERMISSION_MODES } from '../../src/server/constants.js';
import { listenOnSocket } from '../../src/server/listen.js';
import { loadStatic } from '../../src/server/static.js';
import { statePaths } from '../../src/server/state-paths.js';
import { createFakeAgent } from './fake-agent.js';
import { createFakeShell } from './fake-shell.js';
import { createRecordingLogger } from './log.js';
import { openSse, request } from './http.js';
import { makeTmpDir, makeWebRoot } from './tmp.js';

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
 * @typedef {object} AppOptions
 * @property {Map<string, import('../../src/server/static.js').StaticFile>} [files]
 * @property {Record<string, unknown>} [config]
 * @property {Record<string, string | undefined>} [env]
 * @property {() => number} [now]
 * @property {string} [dir] the project root; a new temporary directory by default
 * @property {import('../../src/server/shell.js').CreateShellRunner} [createShell] a fake by default, so no test spawns a shell by accident
 * @property {number} [unstartedIdleMs]
 */
/** @typedef {Awaited<ReturnType<typeof startApp>>} TestApp */
/** @typedef {import('./fake-agent.js').FakeAgent} FakeAgent */

/**
 * @overload
 * @param {import('node:test').TestContext} t
 * @param {AppOptions & {agent: import('../../src/server/sdk.js').Agent}} options
 * @returns {Promise<TestApp>}
 */
/**
 * Without an agent, a fake one is created and its handle (queries, mcp, ...) is part of the result.
 * @overload
 * @param {import('node:test').TestContext} t
 * @param {AppOptions & {agent?: undefined, agentOptions?: Parameters<typeof createFakeAgent>[0]}} [options]
 * @returns {Promise<TestApp & FakeAgent>}
 */
/**
 * @param {import('node:test').TestContext} t
 * @param {AppOptions & {agent?: import('../../src/server/sdk.js').Agent, agentOptions?: Parameters<typeof createFakeAgent>[0]}} [options]
 */
export async function startTestApp(t, { agent, agentOptions, ...options } = {}) {
  if (agent) {
    return startApp(t, { agent, ...options });
  }
  const fake = createFakeAgent(agentOptions);
  return { ...fake, ...(await startApp(t, { agent: fake.agent, ...options })) };
}

/**
 * @param {import('node:test').TestContext} t
 * @param {AppOptions & {agent: import('../../src/server/sdk.js').Agent}} options
 */
async function startApp(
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
  const socketPath = statePaths(dir).socket;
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
    defaultHarness: null,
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

/**
 * @param {import('node:test').TestContext} t
 * @param {{agentOptions?: (root: string) => Parameters<typeof createFakeAgent>[0], app?: AppOptions}} [options]
 * @returns {Promise<TestApp & FakeAgent>}
 */
export async function startStaticTestApp(t, options = {}) {
  const dir = await makeTmpDir(t);
  const files = await loadStatic(await makeWebRoot(t));
  return startTestApp(t, {
    agentOptions: options.agentOptions?.(dir),
    files,
    dir,
    ...options.app,
  });
}

/** @param {{json: any}} response */
export const errorCode = (response) => response.json.error.code;
