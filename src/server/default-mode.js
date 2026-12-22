import { DEFAULT_PERMISSION_MODE, SETTING_SOURCES, asPermissionMode } from './constants.js';
import { resolveDefaultSetting } from './default-setting.js';

/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */

/** @typedef {import('./sdk.js').Agent} Agent */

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
  return resolveDefaultSetting({
    read: async () => {
      const first = await readDefaultMode(agent, cwd, SETTING_SOURCES);
      return first.dropped
        ? (await readDefaultMode(agent, cwd, SETTING_SOURCES_WITHOUT_PROJECT)).wanted
        : first.wanted;
    },
    parse: asPermissionMode,
    fallback: DEFAULT_PERMISSION_MODE,
    refuse: (mode) =>
      mode === 'bypassPermissions' && !allowBypass
        ? `permissions.defaultMode in the Claude Code settings is bypassPermissions; using ${DEFAULT_PERMISSION_MODE} without --allow-bypass`
        : null,
    setting: 'permissions.defaultMode',
    label: 'permission mode',
    unknownKind: 'mode',
    fallbackText: DEFAULT_PERMISSION_MODE,
    log,
  });
}
