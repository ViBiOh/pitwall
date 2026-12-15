import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHistory } from '../../src/server/history.js';
import { createProjectRoot } from '../../src/server/project-root.js';
import { createSessionManager } from '../../src/server/session-manager.js';
import { createRecordingLogger } from './app.js';
import { createFakeAgent } from './fake-agent.js';
import { createFakeShell } from './fake-shell.js';
import { makeFileTmpDir } from './tmp.js';

export const ROOT_DIR = await makeFileTmpDir();
export const WORK_DIR = join(ROOT_DIR, 'work');
export const STATE_DIR = join(ROOT_DIR, 'state');
export const CONFIG_DIR = join(ROOT_DIR, 'config');
export const SECRET = 'tunnel-secret-token';
await mkdir(WORK_DIR);

/**
 * @param {object} [options]
 * @param {Partial<{cwd: string, home: string, stateRoot: string, configDir: string, socketPath: string | null, allowBypass: boolean, claudePath: string | null, permissionMode: import('../../src/protocol.js').PermissionMode, effort: import('../../src/protocol.js').EffortLevel}>} [options.config]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {Parameters<typeof createFakeAgent>[0]} [options.agentOptions]
 * @param {(cwd: string) => Promise<string | null>} [options.readBranch]
 * @param {(entries: import('../../src/server/live-list.js').LiveEntry[]) => void} [options.onLive]
 * @param {import('../../src/server/shell.js').CreateShellRunner} [options.createShell] a fake by default, so no test spawns a shell by accident
 * @param {number} [options.restoreSettleMs]
 * @param {number} [options.unstartedIdleMs]
 */
export function setupManager({
  config = {},
  env = {},
  agentOptions,
  readBranch = async () => null,
  onLive,
  createShell,
  restoreSettleMs = 0,
  unstartedIdleMs,
} = {}) {
  const fake = createFakeAgent(agentOptions);
  const shell = createFakeShell();
  const { log, lines } = createRecordingLogger();
  let clock = 1_000;
  const now = () => (clock += 1);
  const fullConfig = {
    cwd: WORK_DIR,
    home: ROOT_DIR,
    stateRoot: STATE_DIR,
    configDir: CONFIG_DIR,
    socketPath: join(STATE_DIR, 'tunnel.sock'),
    allowBypass: false,
    claudePath: null,
    permissionMode: /** @type {import('../../src/protocol.js').PermissionMode} */ ('default'),
    effort: /** @type {import('../../src/protocol.js').EffortLevel} */ ('medium'),
    ...config,
  };
  const root = createProjectRoot(ROOT_DIR);
  const history = createHistory({ agent: fake.agent, root, now });
  const manager = createSessionManager({
    agent: fake.agent,
    config: fullConfig,
    env,
    history,
    root,
    secrets: [SECRET],
    log,
    now,
    readBranch,
    createShell: createShell ?? shell.createShell,
    onLive,
    restoreSettleMs,
    unstartedIdleMs,
  });
  return { ...fake, manager, history, root, lines, now, shell };
}
