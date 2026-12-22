import { LIMITS } from './limits.js';

/** @typedef {import('../../../src/protocol.js').ServerInfo} ServerInfo */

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
    permissionModes: ['default'],
    defaultPermissionMode: 'default',
    defaultEffort: 'medium',
    limits: LIMITS,
    themes: [],
    ...overrides,
  };
}
