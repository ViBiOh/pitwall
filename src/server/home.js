import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { APP_DIR_NAME } from './constants.js';

/** @param {Record<string, string | undefined>} env */
export const homeDir = (env) => env.HOME || homedir();

/**
 * A relative value would depend on the directory the server was started in, so it is ignored.
 * @param {Record<string, string | undefined>} env
 * @param {string} name
 * @param {string} fallback
 */
function absoluteEnvDir(env, name, fallback) {
  const dir = env[name];
  return dir && isAbsolute(dir) ? dir : fallback;
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} name the XDG variable, such as XDG_CONFIG_HOME
 * @param {string[]} fallbackSegments below the home directory when the variable is not absolute
 */
const xdgDir = (env, name, fallbackSegments) =>
  absoluteEnvDir(env, name, join(homeDir(env), ...fallbackSegments));

/** @param {Record<string, string | undefined>} env */
export const appConfigDir = (env) =>
  join(xdgDir(env, 'XDG_CONFIG_HOME', ['.config']), APP_DIR_NAME);

/** @param {Record<string, string | undefined>} env */
export const appStateDir = (env) =>
  join(xdgDir(env, 'XDG_STATE_HOME', ['.local', 'state']), APP_DIR_NAME);

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} home
 */
export const claudeConfigDir = (env, home) =>
  absoluteEnvDir(env, 'CLAUDE_CONFIG_DIR', join(home, '.claude'));

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} home
 */
export const piAgentDir = (env, home) =>
  absoluteEnvDir(env, 'PI_CODING_AGENT_DIR', join(home, '.pi', 'agent'));
