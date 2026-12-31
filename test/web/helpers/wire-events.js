/** @typedef {import('../../../src/protocol.js').SessionEvent} SessionEvent */
/** @typedef {import('../../../src/protocol.js').PermissionRequest} PermissionRequest */
/** @typedef {import('../../../src/protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../src/protocol.js').BackgroundTask} BackgroundTask */
/** @typedef {import('../../../src/protocol.js').PastSession} PastSession */

let counter = 0;

/**
 * @param {string} type
 * @param {Record<string, unknown>} fields
 * @param {number} [seq]
 * @returns {SessionEvent}
 */
export function event(type, fields, seq = ++counter) {
  return /** @type {SessionEvent} */ (
    /** @type {unknown} */ ({ seq, ts: 1000 + seq, type, ...fields })
  );
}

export function resetCounter() {
  counter = 0;
}

/**
 * @param {Partial<PermissionRequest>} [overrides]
 * @returns {PermissionRequest}
 */
export function permissionRequest(overrides = {}) {
  return {
    requestId: 'req-1',
    kind: 'tool',
    toolUseId: 'tool-1',
    toolName: 'Bash',
    input: { command: 'ls' },
    title: null,
    displayName: null,
    description: null,
    decisionReason: null,
    blockedPath: null,
    agentId: null,
    canAlwaysAllow: true,
    alwaysAllowLabel: 'Bash(ls:*)',
    defaultToNo: false,
    url: null,
    message: null,
    ...overrides,
  };
}

/**
 * @param {Partial<SessionSummary>} [overrides]
 * @returns {SessionSummary}
 */
export function summary(overrides = {}) {
  return {
    id: 's1',
    sdkSessionId: null,
    harness: 'claude',
    cwd: '/work',
    title: 'Fix the bug',
    started: true,
    status: 'idle',
    permissionMode: 'default',
    model: null,
    effort: 'medium',
    gitBranch: null,
    createdAt: 1,
    lastActivityAt: 1,
    lastTurnEndAt: 1,
    turns: 0,
    pending: 0,
    queued: 0,
    waiting: [],
    backgroundTasks: 0,
    attention: null,
    costUsd: null,
    context: null,
    error: null,
    ...overrides,
  };
}

/**
 * @param {Partial<BackgroundTask>} [overrides]
 * @returns {BackgroundTask}
 */
export function task(overrides = {}) {
  return {
    taskId: 't1',
    kind: 'shell',
    description: 'npm test',
    status: 'running',
    startedAt: 1000,
    lastProgress: null,
    ...overrides,
  };
}

/**
 * @param {Partial<PastSession>} [overrides]
 * @returns {PastSession}
 */
export function pastSession(overrides = {}) {
  return {
    id: 'p1',
    harness: 'claude',
    cwd: '/work',
    title: 'Old session',
    lastModified: 1,
    createdAt: null,
    gitBranch: null,
    recentlyActive: false,
    archived: false,
    ...overrides,
  };
}
