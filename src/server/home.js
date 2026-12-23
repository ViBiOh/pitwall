import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { APP_DIR_NAME } from './constants.js';

/** @param {Record<string, string | undefined>} env */
export const homeDir = (env) => env.HOME || homedir();

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} name the XDG variable, such as XDG_CONFIG_HOME
 * @param {string[]} fallbackSegments below the home directory when the variable is not absolute
 */
function xdgDir(env, name, fallbackSegments) {
  const xdg = env[name];
  return xdg && isAbsolute(xdg) ? xdg : join(homeDir(env), ...fallbackSegments);
}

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
export function claudeConfigDir(env, home) {
  const dir = env.CLAUDE_CONFIG_DIR;
  return dir && isAbsolute(dir) ? dir : join(home, '.claude');
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} home
 */
export function piAgentDir(env, home) {
  const dir = env.PI_CODING_AGENT_DIR;
  return dir && isAbsolute(dir) ? dir : join(home, '.pi', 'agent');
}
