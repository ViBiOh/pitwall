import { LIMITS } from './limits.js';

/** @typedef {import('../../../src/protocol.js').ServerInfo} ServerInfo */
/** @typedef {import('../../../src/protocol.js').HarnessInfo} HarnessInfo */

/** @type {HarnessInfo} */
export const CLAUDE_HARNESS = {
  id: 'claude',
  label: 'Claude Code',
  modes: true,
  history: true,
  compact: true,
  resumeCommand: 'claude --resume',
};

/** @type {HarnessInfo} */
export const PI_HARNESS = {
  id: 'pi',
  label: 'pi',
  modes: false,
  history: false,
  compact: false,
  resumeCommand: 'pi --session',
};

/**
 * @param {Partial<ServerInfo>} [overrides]
 * @returns {ServerInfo}
 */
export function serverInfo(overrides = {}) {
  return {
    version: '1',
    host: 'devbox',
    name: 'devbox',
    remote: null,
    platform: 'linux',
    root: '/work',
    defaultCwd: '/work',
    favorites: [],
    projects: [],
    harnesses: [CLAUDE_HARNESS],
    permissionModes: ['default'],
    defaultPermissionMode: 'default',
    defaultEffort: 'medium',
    limits: LIMITS,
    themes: [],
    ...overrides,
  };
}
