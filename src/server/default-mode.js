import { DEFAULT_PERMISSION_MODE, KEY_PREVIEW_CHARS, PERMISSION_MODES } from './constants.js';

/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */

/** @typedef {import('./sdk.js').Agent} Agent */

const SETTING_SOURCES = /** @type {const} */ (['user', 'project', 'local']);
const SETTING_SOURCES_WITHOUT_PROJECT = /** @type {const} */ (['user', 'local']);

/**
 * @param {Pick<Agent, 'resolveSettings' | 'filterEscalatingDefaultMode'>} agent
 * @param {string} cwd
 * @param {readonly ('user' | 'project' | 'local')[]} settingSources
 * @returns {Promise<{wanted: unknown, dropped: boolean}>} dropped: the SDK removed the mode
 */
async function readDefaultMode(agent, cwd, settingSources) {
  const resolved = await agent.resolveSettings({ cwd, settingSources: [...settingSources] });
  const wanted = agent.filterEscalatingDefaultMode(resolved).permissions?.defaultMode;
  return { wanted, dropped: wanted === undefined && !!resolved.effective.permissions?.defaultMode };
}

/**
 * The default mode is permissions.defaultMode as Claude Code itself resolves it: the user, project
 * and local settings merged, minus an escalating mode that only a repository file asked for. The
 * SDK drops that mode from the merge outright, so the user's own setting is read again without
 * the project file rather than letting the repository lower the mode to the fallback.
 * When nothing is configured, or the settings cannot be read or honored, the mode is auto. The
 * settings are only read, never written.
 * @param {object} options
 * @param {PermissionMode | null} options.flag explicit --permission-mode, already validated
 * @param {boolean} options.allowBypass
 * @param {string} options.cwd directory whose project and local settings apply
 * @param {Pick<Agent, 'resolveSettings' | 'filterEscalatingDefaultMode'>} options.agent
 * @param {{info: (message: string) => void, warn: (message: string) => void}} options.log
 * @returns {Promise<PermissionMode>}
 */
export async function resolveDefaultMode({ flag, allowBypass, cwd, agent, log }) {
  if (flag) {
    return flag;
  }
  /** @type {unknown} */
  let wanted;
  try {
    const first = await readDefaultMode(agent, cwd, SETTING_SOURCES);
    wanted = first.dropped
      ? (await readDefaultMode(agent, cwd, SETTING_SOURCES_WITHOUT_PROJECT)).wanted
      : first.wanted;
  } catch (err) {
    log.warn(
      `could not read the Claude Code settings (${err instanceof Error ? err.message : err}); using ${DEFAULT_PERMISSION_MODE}`,
    );
    return DEFAULT_PERMISSION_MODE;
  }
  if (wanted === undefined) {
    return DEFAULT_PERMISSION_MODE;
  }
  const mode = PERMISSION_MODES.find((candidate) => candidate === wanted);
  if (!mode) {
    log.warn(
      `ignoring permissions.defaultMode "${String(wanted).slice(0, KEY_PREVIEW_CHARS)}" in the Claude Code settings: unknown mode`,
    );
    return DEFAULT_PERMISSION_MODE;
  }
  if (mode === 'bypassPermissions' && !allowBypass) {
    log.warn(
      `permissions.defaultMode in the Claude Code settings is bypassPermissions; using ${DEFAULT_PERMISSION_MODE} without --allow-bypass`,
    );
    return DEFAULT_PERMISSION_MODE;
  }
  log.info(`default permission mode ${mode} from the Claude Code settings`);
  return mode;
}
