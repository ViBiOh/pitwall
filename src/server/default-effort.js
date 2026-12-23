import { DEFAULT_EFFORT, SETTING_SOURCES, asClaudeEffort } from './constants.js';
import { resolveDefaultSetting } from './default-setting.js';

/** @typedef {import('../protocol.js').EffortLevel} EffortLevel */

/**
 * The level is --effort when given, which wins over every settings file, managed ones included.
 * Otherwise it is effortLevel as Claude Code resolves it from the user, project and local settings,
 * passed to every session explicitly since an SDK session does not apply it on its own. When
 * nothing is configured, or the settings cannot be read, the level is DEFAULT_EFFORT.
 * @param {object} options
 * @param {EffortLevel | null} options.flag explicit --effort, already validated
 * @param {string} options.cwd directory whose project and local settings apply
 * @param {Pick<import('./sdk.js').Agent, 'resolveSettings'>} options.agent
 * @param {{info: (message: string) => void, warn: (message: string) => void}} options.log
 * @returns {Promise<EffortLevel>}
 */
export async function resolveDefaultEffort({ flag, cwd, agent, log }) {
  if (flag) {
    return flag;
  }
  return resolveDefaultSetting({
    read: async () =>
      (await agent.resolveSettings({ cwd, settingSources: [...SETTING_SOURCES] })).effective
        .effortLevel,
    parse: asClaudeEffort,
    fallback: DEFAULT_EFFORT,
    setting: 'effortLevel',
    label: 'effort',
    unknownKind: 'level',
    fallbackText: `effort ${DEFAULT_EFFORT}`,
    log,
  });
}
