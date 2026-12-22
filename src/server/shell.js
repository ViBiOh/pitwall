import { spawn } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';
import {
  DEFAULT_SHELL,
  SHELL_DRAIN_MS,
  SHELL_LEFTOVER_PROBE_MS,
  SHELL_KILL_GRACE_MS,
  SHELL_NAMES,
  SHELL_OUTPUT_MAX_BYTES,
  SHELL_TIMEOUT_MS,
} from './constants.js';
import { buildShellEnv } from './env.js';
import { createGroupKeeper } from './shell-groups.js';
import { createOutputCollector } from './shell-output.js';

/** @typedef {import('./shell-result.js').ShellResult} ShellResult */
/** @typedef {{promise: Promise<ShellResult>, kill: () => void}} ShellRun */
/** @typedef {{run: (command: string) => ShellRun, close: () => void}} ShellRunner */
/** @typedef {typeof createShellRunner} CreateShellRunner */

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string} the user's shell when it is a known one given by an absolute path
 */
export function pickShell(env) {
  const wanted = env.SHELL;
  return typeof wanted === 'string' && isAbsolute(wanted) && SHELL_NAMES.includes(basename(wanted))
    ? wanted
    : DEFAULT_SHELL;
}

/**
 * Runs `!` commands for one session: as the user, in the session directory, outside Claude Code.
 * The shell gets a process group of its own and no terminal, so a password prompt fails instead
 * of reading from the terminal of the server, and a timeout or a cancel reaches every process it
 * started. A job a command left running in the background outlives the command but not the
 * session: close stops every group still alive.
 * @param {object} deps
 * @param {Record<string, string | undefined>} deps.env the environment of the session's Claude Code
 * @param {string} deps.cwd
 * @param {(text: string) => string} [deps.scrub]
 * @param {number} [deps.timeoutMs]
 * @param {number} [deps.killGraceMs]
 * @param {number} [deps.drainMs]
 * @param {number} [deps.probeMs] how often the groups left running are checked for members
 * @param {number} [deps.maxBytes] per stream
 * @param {() => number} [deps.now]
 * @param {typeof spawn} [deps.spawnChild]
 * @param {(pid: number, signal: NodeJS.Signals | 0) => void} [deps.killProcess]
 * @returns {ShellRunner}
 */
export function createShellRunner({
  env,
  cwd,
  scrub = (text) => text,
  timeoutMs = SHELL_TIMEOUT_MS,
  killGraceMs = SHELL_KILL_GRACE_MS,
  drainMs = SHELL_DRAIN_MS,
  probeMs = SHELL_LEFTOVER_PROBE_MS,
  maxBytes = SHELL_OUTPUT_MAX_BYTES,
  now = Date.now,
  spawnChild = spawn,
  killProcess = (pid, signal) => process.kill(pid, signal),
}) {
  const shell = pickShell(env);
  const shellEnv = buildShellEnv(env);
  const groups = createGroupKeeper({ killProcess, probeMs, killGraceMs });

  return {
    close: groups.stopAll,

    run(command) {
      const startedAt = now();
      const stdout = createOutputCollector(maxBytes);
      const stderr = createOutputCollector(maxBytes);
      /** @type {(result: ShellResult) => void} */
      let settle = () => {};
      /** @type {Promise<ShellResult>} */
      const promise = new Promise((resolve) => {
        settle = resolve;
      });
      /** @type {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, import('node:stream').Readable> | null} */
      let child = null;
      let done = false;
      let stopping = false;
      let timedOut = false;
      let cancelled = false;
      /** @type {number | null} */
      let exitCode = null;
      /** @type {string | null} */
      let exitSignal = null;
      /** @type {ReturnType<typeof setTimeout>[]} */
      const timers = [];

      /** @param {NodeJS.Signals} signal */
      function signalGroup(signal) {
        if (child?.pid === undefined) {
          return;
        }
        try {
          killProcess(-child.pid, signal);
        } catch {
          // The group is gone already
        }
      }

      /** @param {unknown} [failure] the shell could not be started */
      function finish(failure) {
        if (done) {
          return;
        }
        done = true;
        for (const timer of timers) {
          clearTimeout(timer);
        }
        // What a stopped shell left behind in its group goes too
        if (stopping) {
          signalGroup('SIGKILL');
        } else if (child?.pid !== undefined) {
          groups.keep(child.pid);
        }
        child?.stdout.destroy();
        child?.stderr.destroy();
        const out = stdout.finish();
        const err = stderr.finish();
        const code = /** @type {{code?: unknown}} */ (failure ?? {}).code;
        const reason = typeof code === 'string' ? code : String(failure);
        settle({
          stdout: scrub(out.text),
          stderr: scrub(
            failure === undefined ? err.text : `Could not run the command with ${shell}: ${reason}`,
          ),
          exitCode,
          signal: exitSignal,
          timedOut,
          cancelled,
          truncated: out.truncated || err.truncated,
          durationMs: now() - startedAt,
        });
      }

      function stop() {
        if (done || stopping) {
          return;
        }
        stopping = true;
        signalGroup('SIGTERM');
        timers.push(setTimeout(() => signalGroup('SIGKILL'), killGraceMs));
      }

      try {
        child = spawnChild(shell, ['-c', command], {
          cwd,
          env: shellEnv,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        finish(err);
        return { promise, kill: () => {} };
      }
      child.on('error', (err) => finish(err));
      child.stdout.on('data', (chunk) => stdout.add(chunk));
      child.stderr.on('data', (chunk) => stderr.add(chunk));
      child.on('exit', (code, signal) => {
        exitCode = code;
        exitSignal = signal;
        timers.push(setTimeout(() => finish(), drainMs));
      });
      child.on('close', () => finish());
      timers.push(
        setTimeout(() => {
          timedOut = true;
          stop();
        }, timeoutMs),
      );
      return {
        promise,
        kill() {
          if (!done && !stopping) {
            cancelled = true;
            stop();
          }
        },
      };
    },
  };
}
