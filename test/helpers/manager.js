import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createClaudeHarness } from '../../src/server/claude-harness.js';
import { createClaudeHistory } from '../../src/server/claude-history.js';
import { createHistory } from '../../src/server/history.js';
import { claudeConfigDir } from '../../src/server/home.js';
import { createPiHarness } from '../../src/server/pi-harness.js';
import { createProjectRoot } from '../../src/server/project-root.js';
import { createSessionManager } from '../../src/server/session-manager.js';
import { statePaths } from '../../src/server/state-paths.js';
import { createRecordingLogger } from './log.js';
import { createFakeAgent } from './fake-agent.js';
import { createFakePi } from './fake-pi.js';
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
 * @param {string} [options.rootDir] the project root, which also holds the state and config directories; a directory shared by the helper by default
 * @param {() => number} [options.now] a clock that ticks by 1 on every call by default
 * @param {Partial<{cwd: string, home: string, stateRoot: string, configDir: string, socketPath: string | null, allowBypass: boolean, claudePath: string | null, permissionMode: import('../../src/protocol.js').PermissionMode, effort: import('../../src/protocol.js').EffortLevel, defaultHarness: import('../../src/server/constants.js').HarnessId | null}>} [options.config]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {Parameters<typeof createFakeAgent>[0]} [options.agentOptions]
 * @param {(cwd: string) => Promise<string | null>} [options.readBranch]
 * @param {(entries: import('../../src/server/live-list.js').LiveEntry[]) => void} [options.onLive]
 * @param {import('../../src/server/shell.js').CreateShellRunner} [options.createShell] a fake by default, so no test spawns a shell by accident
 * @param {number} [options.restoreSettleMs]
 * @param {number} [options.unstartedIdleMs]
 * @param {ReturnType<typeof createRecordingLogger>} [options.logger] a new recording logger by default
 */
export function setupManager({
  rootDir = ROOT_DIR,
  now: givenNow,
  config = {},
  env = {},
  agentOptions,
  readBranch = async () => null,
  onLive,
  createShell,
  restoreSettleMs = 0,
  unstartedIdleMs,
  logger = createRecordingLogger(),
} = {}) {
  const fake = createFakeAgent(agentOptions);
  const fakePi = createFakePi();
  const shell = createFakeShell();
  const { log, lines } = logger;
  let clock = 1_000;
  const now = givenNow ?? (() => (clock += 1));
  const stateDir = join(rootDir, 'state');
  const fullConfig = {
    cwd: WORK_DIR,
    home: rootDir,
    stateRoot: stateDir,
    configDir: join(rootDir, 'config'),
    socketPath: statePaths(stateDir).socket,
    allowBypass: false,
    claudePath: null,
    permissionMode: /** @type {import('../../src/protocol.js').PermissionMode} */ ('default'),
    effort: /** @type {import('../../src/protocol.js').EffortLevel} */ ('medium'),
    defaultHarness: null,
    ...config,
  };
  const root = createProjectRoot(rootDir);
  const harnesses = [
    createClaudeHarness({
      agent: fake.agent,
      config: fullConfig,
      env,
      secrets: [SECRET],
      now,
      history: createClaudeHistory({
        agent: fake.agent,
        projectsDir: join(claudeConfigDir(env, fullConfig.home), 'projects'),
        log,
      }),
    }),
    // The home is the temp root, so pi history never reads the real ~/.pi
    createPiHarness({
      piPath: '/opt/pi/bin/pi',
      env,
      secrets: [SECRET],
      home: rootDir,
      stateDir,
      now,
      log,
      spawnPi: fakePi.spawnPi,
    }),
  ];
  const history = createHistory({
    sources: harnesses.map((harness) => harness.history),
    root,
    now,
  });
  const manager = createSessionManager({
    harnesses,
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
  return { ...fake, fakePi, manager, history, root, lines, now, shell };
}
