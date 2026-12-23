import { afterEach, beforeEach, mock } from 'node:test';

import { fakeEvent, installDom, one } from './dom.js';

/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */

installDom();
const { createHeader } = await import('../../../src/web/js/ui/header.js');

/** @type {string[]} */
export let calls;
/** @type {ReturnType<typeof createHeader>} */
export let header;
/** @type {string|null} */
let renameAnswer;

/** @type {string|null|undefined} what onHarness resolves to, the picked harness when undefined */
let harnessAnswer;

/** @param {string|null|undefined} answer what the next harness pick resolves to: null for a failure, undefined for the picked one */
export function answerHarness(answer) {
  harnessAnswer = answer;
}

/** @param {string|null} answer what the next rename resolves to, null when it succeeds */
export function answerRename(answer) {
  renameAnswer = answer;
}

export const select = () => one(header.el, 'select[aria-label="Permission mode"]');
export const modelSelect = () => one(header.el, '.model-select');
export const effortSelect = () => one(header.el, '.effort-select');
export const harnessSelect = () => one(header.el, '.harness-select');
export const meter = () => one(header.el, '.context-meter');

/**
 * @param {AppState} state
 * @param {string} mode
 */
export function pick(state, mode) {
  header.update(state);
  select().value = mode;
  select().dispatchEvent(fakeEvent('change'));
}

export function setupHeader() {
  beforeEach(() => {
    installDom();
    mock.timers.enable({ apis: ['setInterval'] });
    calls = [];
    renameAnswer = null;
    harnessAnswer = undefined;
    header = createHeader({
      onMenu: () => {},
      onMode: async (sessionId, mode) => {
        calls.push(`session ${sessionId} ${mode}`);
        return { permissionMode: mode };
      },
      onDraftMode: (mode) => calls.push(`next ${mode}`),
      onHarness: async (sessionId, harness) => {
        calls.push(`harness ${sessionId} ${harness}`);
        return harnessAnswer === undefined ? harness : harnessAnswer;
      },
      onModel: async (sessionId, model) => {
        calls.push(`model ${sessionId} ${model}`);
        return { model };
      },
      onEffort: async (sessionId, effort) => {
        calls.push(`effort ${sessionId} ${effort}`);
        return { effort };
      },
      onResume: () => {},
      onClose: () => {},
      onBell: () => {},
      onPopover: (popover) => calls.push(`popover ${popover}`),
      onRenameStart: (sessionId) => calls.push(`rename start ${sessionId}`),
      onRename: async (sessionId, title) => {
        calls.push(`rename ${sessionId} ${title}`);
        return renameAnswer;
      },
      onRenameEnd: () => calls.push('rename end'),
      onActivity: () => {},
      onCompact: (sessionId) => calls.push(`compact ${sessionId}`),
      onStopTask: async (sessionId, taskId) => {
        calls.push(`stop ${sessionId} ${taskId}`);
        return true;
      },
      mcp: {
        reconnectMcp: async (sessionId, name) => {
          calls.push(`reconnect ${sessionId} ${name}`);
          return { ok: true, result: { servers: [] } };
        },
        setMcpEnabled: async (sessionId, name, enabled) => {
          calls.push(`enable ${sessionId} ${name} ${enabled}`);
          return { ok: true, result: { servers: [] } };
        },
        startMcpAuth: async () => ({ ok: true, result: { status: 'authorized', servers: [] } }),
        finishMcpAuth: async () => ({ ok: true, result: { servers: [] } }),
        signOutMcp: async () => ({ ok: true, result: { servers: [] } }),
      },
    });
  });

  afterEach(() => mock.timers.reset());
}
