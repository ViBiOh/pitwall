import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { RANDOM_ID_BYTES } from './constants.js';
import { createClaudeHarness } from './claude-harness.js';
import { createClaudeHistory } from './claude-history.js';
import { createCleanup } from './cleanup.js';
import { claudeConfigDir } from './home.js';
import { createHistory } from './history.js';
import { createLiveList } from './live-list.js';
import { createPiHarness } from './pi-harness.js';
import { createProjectRoot } from './project-root.js';
import { createRoutes } from './routes.js';
import { createRouter } from './router.js';
import { createSessionManager } from './session-manager.js';
import { createStreamHandler } from './stream.js';

/**
 * Everything behind the HTTP pipeline: the sessions, their history and the routes that reach them.
 * @param {object} deps
 * @param {import('./config.js').AppConfig} deps.config
 * @param {import('./sdk.js').Agent} deps.agent
 * @param {Record<string, string | undefined>} deps.env
 * @param {string} deps.version
 * @param {string[]} deps.secrets
 * @param {import('../protocol.js').ThemeInfo[]} deps.themes
 * @param {import('./log.js').Logger} deps.log
 * @param {() => number} deps.now
 * @param {import('./host-browser.js').OpenUrl | null} deps.openUrl
 * @param {import('./shell.js').CreateShellRunner} [deps.createShell]
 * @param {number} [deps.restoreSettleMs]
 * @param {number} [deps.unstartedIdleMs]
 */
export function createServices({
  config,
  agent,
  env,
  version,
  secrets,
  themes,
  log,
  now,
  openUrl,
  createShell,
  restoreSettleMs,
  unstartedIdleMs,
}) {
  const root = createProjectRoot(config.root);
  const live = createLiveList({ stateDir: config.stateDir, log });
  const claudeHistory = createClaudeHistory({
    agent,
    projectsDir: join(claudeConfigDir(env, config.home), 'projects'),
    log,
  });
  const harnesses = [
    createClaudeHarness({ agent, config, env, secrets, now, openUrl, history: claudeHistory }),
    ...(config.piPath
      ? [
          createPiHarness({
            piPath: config.piPath,
            env,
            secrets,
            home: config.home,
            stateDir: config.stateDir,
            now,
            log,
          }),
        ]
      : []),
  ];
  const history = createHistory({
    sources: harnesses.map((harness) => harness.history),
    root,
    now,
  });
  const manager = createSessionManager({
    harnesses,
    config,
    env,
    history,
    root,
    secrets,
    log,
    now,
    createShell,
    onLive: (entries) => live.save(entries),
    restoreSettleMs,
    unstartedIdleMs,
  });
  const cleanup = createCleanup({
    history,
    liveIds: () => manager.ids(),
    lock: (sessionId) => manager.lock(sessionId),
    onChange: () => manager.bumpHistoryRevision(),
    log,
  });
  const stream = createStreamHandler({
    manager,
    version,
    bootId: randomBytes(RANDOM_ID_BYTES).toString('hex'),
  });
  const router = createRouter(
    createRoutes({
      config,
      version,
      manager,
      history,
      cleanup,
      stream,
      themes,
      harnesses: harnesses.map((harness) => harness.info),
    }),
  );
  return { live, manager, stream, router };
}
