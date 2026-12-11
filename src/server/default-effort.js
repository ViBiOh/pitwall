import { DEFAULT_EFFORT, EFFORT_LEVELS, KEY_PREVIEW_CHARS, SETTING_SOURCES } from './constants.js';

/** @typedef {import('../protocol.js').EffortLevel} EffortLevel */

/**
 * The level is effortLevel as Claude Code resolves it from the user, project and local settings,
 * passed to every session explicitly since an SDK session does not apply it on its own. When
 * nothing is configured, or the settings cannot be read, the level is DEFAULT_EFFORT.
 * @param {object} options
 * @param {string} options.cwd directory whose project and local settings apply
 * @param {Pick<import('./sdk.js').Agent, 'resolveSettings'>} options.agent
 * @param {{info: (message: string) => void, warn: (message: string) => void}} options.log
 * @returns {Promise<EffortLevel>}
 */
export async function resolveDefaultEffort({ cwd, agent, log }) {
  /** @type {unknown} */
  let wanted;
  try {
    const resolved = await agent.resolveSettings({ cwd, settingSources: [...SETTING_SOURCES] });
    wanted = resolved.effective.effortLevel;
  } catch (err) {
    log.warn(
      `could not read the Claude Code settings (${err instanceof Error ? err.message : err}); using effort ${DEFAULT_EFFORT}`,
    );
    return DEFAULT_EFFORT;
  }
  if (wanted === undefined) {
    return DEFAULT_EFFORT;
  }
  const effort = EFFORT_LEVELS.find((level) => level === wanted);
  if (!effort) {
    log.warn(
      `ignoring effortLevel "${String(wanted).slice(0, KEY_PREVIEW_CHARS)}" in the Claude Code settings: unknown level`,
    );
    return DEFAULT_EFFORT;
  }
  log.info(`default effort ${effort} from the Claude Code settings`);
  return effort;
}
