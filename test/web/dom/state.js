import { initialState, reducer } from '../../../src/web/js/lib/store.js';
import { event, permissionRequest, summary } from '../helpers/events.js';
import { LIMITS } from '../helpers/limits.js';

/** @typedef {import('../../../src/web/js/lib/store.js').AppState} AppState */
/** @typedef {import('../../../src/protocol.js').PermissionRequest} PermissionRequest */
/** @typedef {import('../../../src/protocol.js').ServerInfo} ServerInfo */

/** @type {ServerInfo} */
export const INFO = {
  version: '1',
  host: 'devbox',
  name: 'devbox',
  remote: true,
  platform: 'linux',
  root: '/work',
  defaultCwd: '/work/app',
  favorites: [{ label: 'Tunnel', path: '/work/tunnel' }],
  projects: ['/work/other'],
  permissionModes: ['default', 'acceptEdits', 'plan', 'auto'],
  defaultPermissionMode: 'auto',
  defaultEffort: 'xhigh',
  limits: LIMITS,
  themes: [
    {
      id: 'hud',
      label: 'HUD',
      productName: 'JARVIS',
      greeting: 'Hello sir',
      themeColor: '#050a12',
      wakeWord: 'Jarvis',
      wakeReplies: ['At your service, sir.', 'Right away, sir.'],
    },
    {
      id: 'snow',
      label: 'Snow',
      productName: null,
      greeting: null,
      themeColor: null,
      wakeWord: null,
      wakeReplies: [],
    },
  ],
};

/**
 * @param {import('../../../src/web/js/lib/store.js').Action[]} actions
 * @param {AppState} [start]
 * @returns {AppState}
 */
export function run(actions, start = initialState) {
  return actions.reduce(reducer, start);
}

/**
 * @param {Partial<PermissionRequest>[]} requests pending permission requests of session s1
 * @returns {AppState}
 */
export function pendingState(requests) {
  return run([
    { type: 'info/loaded', info: INFO, preferredMode: null },
    { type: 'stream/sessions', sessions: [summary({ pending: requests.length })] },
    { type: 'route/changed', route: { view: 'session', id: 's1' } },
    {
      type: 'stream/events',
      sessionId: 's1',
      entries: requests.map((request, index) => ({
        event: event('permission_request', permissionRequest(request)),
        frameId: `log-${index}`,
      })),
    },
  ]);
}

/**
 * @param {import('../../../src/web/js/lib/store.js').Action[]} [extra]
 * @returns {AppState} session s1 is open and live
 */
export function sessionState(extra = []) {
  return run(
    [
      { type: 'info/loaded', info: INFO, preferredMode: null },
      { type: 'stream/sessions', sessions: [summary()] },
      { type: 'route/changed', route: { view: 'session', id: 's1' } },
      ...extra,
    ],
    initialState,
  );
}

/**
 * @param {import('../../../src/web/js/lib/store.js').Action[]} [extra]
 * @returns {AppState} session n1, which nothing was sent to, is open while session s1 stays live
 */
export function unstartedState(extra = []) {
  return run([
    { type: 'info/loaded', info: INFO, preferredMode: null },
    {
      type: 'stream/sessions',
      sessions: [
        summary(),
        summary({ id: 'n1', title: 'New session', started: false, model: 'default' }),
      ],
    },
    { type: 'route/changed', route: { view: 'session', id: 'n1' } },
    ...extra,
  ]);
}
