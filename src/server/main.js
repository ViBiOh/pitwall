import { fileURLToPath } from 'node:url';
import {
  DEFAULT_URL_PORT,
  FORWARD_LINE_PREFIX,
  LOGIN_LINK_MARKER,
  LOOPBACK_HOST,
  PI_HARNESS,
  SHUTDOWN_GRACE_MS,
} from './constants.js';
import { parseCli, USAGE } from './config.js';
import { createApp } from './app.js';
import { resolveDefaultEffort } from './default-effort.js';
import { resolveDefaultMode } from './default-mode.js';
import { buildChildEnv } from './env.js';
import { createHostOpener, hostBrowserCommand } from './host-browser.js';
import { loadFavorites } from './favorites.js';
import { listenOnPort, listenOnSocket } from './listen.js';
import { ensurePrivateDir } from './private-fs.js';
import { createLogger, logFailure } from './log.js';
import { openLogFile } from './log-file.js';
import { readServerPid, removePidFile, writePidFile } from './pid-file.js';
import { MANIFEST_PATH, manifestFile } from './manifest.js';
import { createProjectRoot } from './project-root.js';
import { loadStatic } from './static.js';
import { loadThemes } from './themes.js';
import { mintLoginCode, pruneSpentLoginCodes, revokeLoginCodes } from './login-codes.js';
import { loadToken, resolveToken } from './token.js';
import { loadVersion } from './version.js';
import { errorMessage } from './errors.js';
import { statePaths } from './state-paths.js';
import { findExecutable } from './executable.js';

/** @typedef {import('./config.js').Config} Config */

const BIN_PATH = fileURLToPath(new URL('../../bin/pitwall.js', import.meta.url));

// A closed terminal sends SIGHUP: the server leaves cleanly, as it does for SIGTERM
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
/** @typedef {import('./config.js').AppConfig} AppConfig */
/**
 * @typedef {object} Deps
 * @property {Record<string, string | undefined>} env
 * @property {{write: (text: string) => unknown}} stdout
 * @property {{write: (text: string) => unknown}} stderr
 * @property {import('node:events').EventEmitter} signals
 * @property {(code: number) => void} exit
 * @property {string} webRoot
 * @property {(pid: number) => Promise<string | null>} [startTime] reads when a process started
 * @property {import('./sdk.js').Agent} [agent]
 */

/** @param {{urlPort: number}} config @param {string} code */
const loginUrl = (config, code) => `http://${LOOPBACK_HOST}:${config.urlPort}/#login=${code}`;

/**
 * A word of ssh_config, which splits on spaces unless the word is in double quotes.
 * @param {string} text
 */
const sshConfigWord = (text) =>
  /[\s"\\]/.test(text) ? `"${text.replace(/["\\]/g, '\\$&')}"` : text;

/**
 * Neither the token nor a login code is printed here: the banner ends up in terminal scrollback,
 * which other processes of the same user can read. A port serves a browser on this machine as
 * well as a forwarded one, so the forward is offered as optional there. scripts/pitwall.sh relays
 * the line that starts with FORWARD_LINE_PREFIX.
 * @param {AppConfig} config
 * @param {string} version
 */
function bannerLines(config, version) {
  const target = config.socketPath ?? `${LOOPBACK_HOST}:${config.port}`;
  const forwardLabel =
    config.socketPath === null
      ? `${FORWARD_LINE_PREFIX}~/.ssh/config, only for a browser on another machine:`
      : `${FORWARD_LINE_PREFIX}~/.ssh/config:`;
  const urlFlags = [
    ...(config.instance === null ? [] : [`--instance=${config.instance}`]),
    ...(config.urlPort === DEFAULT_URL_PORT ? [] : [`--url-port=${config.urlPort}`]),
  ];
  return [
    `pitwall ${version} · ${config.name}`,
    `root ${config.root} · default directory ${config.cwd} · permission mode ${config.permissionMode}`,
    `listening on ${target}`,
    `${forwardLabel}  LocalForward ${LOOPBACK_HOST}:${config.urlPort} ${sshConfigWord(target)}`,
    `${LOGIN_LINK_MARKER} run \`${['node bin/pitwall.js url', ...urlFlags].join(' ')}\` (or \`make url\`)`,
  ];
}

/**
 * One `name value` pair per line, for `make status` to read.
 * @param {Config} config
 * @param {import('./pid-file.js').ServerPid} server
 */
function statusLines(config, server) {
  return [
    `listen ${config.socketPath ?? `${LOOPBACK_HOST}:${config.port}`}`,
    `logfile ${statePaths(config.stateDir).log}`,
    `pidfile ${statePaths(config.stateDir).pid}`,
    ...(server.state === 'running' ? [`pid ${server.pid}`] : []),
    ...(server.state === 'stale' ? [`stale ${server.pid ?? 'unreadable'}`] : []),
  ];
}

/**
 * @param {string[]} argv
 * @param {Partial<Deps>} [deps]
 * @returns {Promise<number>} the process exit code
 */
export async function main(argv, deps = {}) {
  const {
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    signals = process,
    exit = process.exit,
    webRoot = fileURLToPath(new URL('../web/', import.meta.url)),
    startTime,
  } = deps;
  const parsed = parseCli(argv, env);
  if (parsed.command === 'error') {
    stderr.write(`pitwall: ${parsed.message}\n${parsed.usage ? `\n${USAGE}` : ''}`);
    return parsed.usage ? 2 : 1;
  }
  if (parsed.command === 'help') {
    stdout.write(USAGE);
    return 0;
  }
  const version = await loadVersion();
  if (parsed.command === 'version') {
    stdout.write(`${version}\n`);
    return 0;
  }
  const { config } = parsed;
  try {
    if (parsed.command === 'url') {
      await loadToken(config.stateDir);
      const { code } = await mintLoginCode(config.stateDir);
      stdout.write(`${loginUrl(config, code)}\n`);
      return 0;
    }
    if (parsed.command === 'logfile') {
      stdout.write(`${statePaths(config.stateDir).log}\n`);
      return 0;
    }
    if (parsed.command === 'status') {
      const server = await readServerPid(config.stateDir, {
        bin: BIN_PATH,
        instance: config.instance,
        startTime,
      });
      stdout.write(`${statusLines(config, server).join('\n')}\n`);
      return 0;
    }
    return await run(config, version, {
      env,
      stdout,
      stderr,
      signals,
      exit,
      webRoot,
      agent: deps.agent,
    });
  } catch (err) {
    stderr.write(`pitwall: ${errorMessage(err)}\n`);
    return 1;
  }
}

/**
 * @param {Config} flags
 * @param {string} version
 * @param {Deps} deps
 */
async function run(flags, version, { env, stdout, stderr, signals, exit, webRoot, agent }) {
  const earlyLog = createLogger({ debug: flags.debug, out: stderr });
  await ensurePrivateDir(flags.stateDir, earlyLog);
  const logFile = openLogFile(statePaths(flags.stateDir).log, {
    onError: (err) =>
      earlyLog.warn(`server log file unavailable, will retry: ${errorMessage(err)}`),
  });
  const log = createLogger({
    debug: flags.debug,
    out: {
      write(line) {
        stderr.write(line);
        logFile.write(line);
      },
    },
  });
  try {
    return await serve(flags, version, { env, stdout, signals, exit, webRoot, log, agent });
  } finally {
    logFile.close();
  }
}

/**
 * Checked only when the server starts: status and url must keep working for a running server from a
 * shell whose PATH has no pi.
 * @param {Config} flags
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
function resolvePiPath({ piPath, defaultHarness }, env) {
  const path = piPath ?? findExecutable('pi', env);
  if (path === null && defaultHarness === PI_HARNESS) {
    throw new Error('--default-harness pi needs pi, install it on the PATH or give --pi-path');
  }
  return path;
}

/**
 * @param {Config} flags
 * @param {string} version
 * @param {Omit<Deps, 'stderr'> & {log: import('./log.js').Logger}} deps
 */
async function serve(flags, version, { env, stdout, signals, exit, webRoot, log, agent }) {
  const { projects, permissionMode, effort, ...rest } = flags;
  const piPath = resolvePiPath(flags, env);
  const sdk = agent ?? (await import('./sdk.js')).createSdkAgent();
  /** @type {AppConfig} */
  const config = {
    ...rest,
    permissionMode: await resolveDefaultMode({
      flag: permissionMode,
      allowBypass: flags.allowBypass,
      cwd: flags.cwd,
      agent: sdk,
      log,
    }),
    effort: await resolveDefaultEffort({ flag: effort, cwd: flags.cwd, agent: sdk, log }),
    piPath,
    favorites: await loadFavorites({
      flags: projects,
      env,
      root: createProjectRoot(flags.root),
      log,
    }),
  };
  const { token, persist } = await resolveToken(config.stateDir, {
    rotate: config.rotateToken,
    log,
  });
  const child = buildChildEnv(env, version, config.envDeny);
  const themed = await loadThemes(webRoot);
  if (child.stripped.length > 0) {
    log.info(`not passing to the agent: ${child.stripped.join(', ')}`);
  }
  const app = createApp({
    config,
    agent: sdk,
    env: child.env,
    version,
    token,
    files: new Map([
      ...(await loadStatic(webRoot)),
      ...themed.files,
      [MANIFEST_PATH, manifestFile(config)],
    ]),
    themes: themed.themes,
    log,
    openUrl: config.hostBrowser
      ? createHostOpener({ command: hostBrowserCommand(env, process.platform), env: child.env })
      : null,
  });

  await pruneSpentLoginCodes(config.stateDir);
  if (config.socketPath) {
    await listenOnSocket(app.server, config.socketPath);
  } else {
    await listenOnPort(app.server, /** @type {number} */ (config.port));
  }
  const { scrub } = app;
  app.server.on('error', (err) =>
    log.error(`listener error, still serving: ${scrub(err.message)}`),
  );
  try {
    await persist();
    if (config.rotateToken) {
      await revokeLoginCodes(config.stateDir);
    }
    await writePidFile(config.stateDir, { bin: BIN_PATH, instance: config.instance });
  } catch (err) {
    await app.close();
    throw err;
  }
  app
    .restore(config.restore)
    .catch((err) => log.error(`restore failed: ${scrub(errorMessage(err))}`));

  const stop = async () => {
    await app.close();
    await removePidFile(config.stateDir);
  };
  /** @type {Promise<void> | null} */
  let stopping = null;
  const stopOnce = () => {
    stopping ??= (async () => {
      const forced = setTimeout(() => exit(1), SHUTDOWN_GRACE_MS);
      forced.unref();
      try {
        await stop();
      } finally {
        clearTimeout(forced);
      }
    })();
    return stopping;
  };
  const onFatal = (/** @type {unknown} */ err) => {
    logFailure(log, scrub, 'uncaught exception', err);
    stopOnce()
      .catch((stopErr) => log.error(`shutdown failed: ${scrub(errorMessage(stopErr))}`))
      .finally(() => exit(1));
  };
  signals.on('uncaughtException', onFatal);
  if (config.root === config.home) {
    log.warn(
      'the root is your home directory, so sessions can run anywhere in it; narrow it with --root (ROOT in .env)',
    );
  }
  stdout.write(`${bannerLines(config, version).join('\n')}\n`);

  /** @type {() => void} */
  let onStopSignal = () => {};
  await new Promise((resolve) => {
    onStopSignal = () => resolve(undefined);
    for (const signal of STOP_SIGNALS) {
      signals.on(signal, onStopSignal);
    }
  });
  try {
    await stopOnce();
  } finally {
    for (const signal of STOP_SIGNALS) {
      signals.off(signal, onStopSignal);
    }
    signals.off('uncaughtException', onFatal);
  }
  return 0;
}
