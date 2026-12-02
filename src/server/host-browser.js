import { spawn } from 'node:child_process';
import { HOST_BROWSER_SETTLE_MS } from './constants.js';

/** @typedef {(url: string) => Promise<boolean>} OpenUrl */

/** @type {Record<string, string>} */
const PLATFORM_OPENERS = { darwin: 'open' };
const DEFAULT_OPENER = 'xdg-open';
// BROWSER may hold a list or a command with arguments; only a lone program is run, never a shell
const LONE_COMMAND_RE = /^[^\s:%]+$/;

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} platform
 * @returns {string}
 */
export function hostBrowserCommand(env, platform) {
  const browser = env.BROWSER;
  if (browser !== undefined && LONE_COMMAND_RE.test(browser)) {
    return browser;
  }
  return PLATFORM_OPENERS[platform] ?? DEFAULT_OPENER;
}

/**
 * Opens an address with the browser opener of the host. Where that opener reaches the laptop
 * browser and forwards local callbacks (a remote workspace helper), an OAuth redirect to localhost
 * lands on the host and needs no paste. An opener still running after the settle time may be the
 * one serving that redirect, so it is never killed.
 * @param {object} deps
 * @param {string} deps.command
 * @param {Record<string, string | undefined>} deps.env
 * @param {typeof spawn} [deps.spawnProcess]
 * @param {number} [deps.settleMs]
 * @returns {OpenUrl}
 */
export function createHostOpener({
  command,
  env,
  spawnProcess = spawn,
  settleMs = HOST_BROWSER_SETTLE_MS,
}) {
  return (url) =>
    new Promise((resolve) => {
      let child;
      try {
        child = spawnProcess(command, [url], { env, stdio: 'ignore', detached: true });
      } catch {
        resolve(false);
        return;
      }

      const timer = setTimeout(() => {
        child.unref();
        resolve(true);
      }, settleMs);
      child.once('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
}
