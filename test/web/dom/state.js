import { reducer } from '../../../src/web/js/lib/store.js';
import { initialState } from '../../../src/web/js/lib/state.js';
import { event, permissionRequest, summary } from '../helpers/wire-events.js';
import { serverInfo, twoHarnesses } from '../helpers/server-info.js';

/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */
/** @typedef {import('../../../src/protocol.js').PermissionRequest} PermissionRequest */

export const INFO = serverInfo({
  remote: true,
  defaultCwd: '/work/app',
  favorites: [{ label: 'Tunnel', path: '/work/tunnel' }],
  projects: ['/work/other'],
  permissionModes: ['default', 'acceptEdits', 'plan', 'auto'],
  defaultPermissionMode: 'auto',
  defaultEffort: 'xhigh',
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
});

export const TWO_HARNESSES = twoHarnesses(INFO);

/**
 * @param {AppState} [start]
 * @returns {AppState} the state once the server offers pi next to Claude Code
 */
export function withPi(start = initialState) {
  return run([{ type: 'info/refreshed', info: TWO_HARNESSES }], start);
}

/**
 * @param {import('../../../src/web/js/lib/state.js').Action[]} actions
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
    { type: 'route/changed', value: { view: 'session', id: 's1' } },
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
 * @param {object} options
 * @param {import('../../../src/protocol.js').SessionSummary[]} [options.sessions]
 * @param {import('../../../src/protocol.js').PastSession[]} [options.items] the past sessions of the first page
 * @param {boolean} [options.hasMore]
 * @param {boolean} [options.archived] the page was asked with archived sessions
 * @param {import('../../../src/web/js/lib/state.js').Action[]} [options.extra] applied before the past page lands
 * @returns {AppState} the server info is loaded, with live sessions and a page of past ones
 */
export function listState({
  sessions = [],
  items = [],
  hasMore = false,
  archived = false,
  extra = [],
}) {
  return run([
    { type: 'info/loaded', info: INFO, preferredMode: null },
    { type: 'stream/sessions', sessions },
    ...extra,
    {
      type: 'past/loaded',
      cwd: null,
      archived,
      items,
      hasMore,
      nextOffset: items.length,
      append: false,
    },
  ]);
}

/**
 * @param {import('../../../src/web/js/lib/state.js').Action[]} [extra]
 * @returns {AppState} session s1 is open and live
 */
export function sessionState(extra = []) {
  return run(
    [
      { type: 'info/loaded', info: INFO, preferredMode: null },
      { type: 'stream/sessions', sessions: [summary()] },
      { type: 'route/changed', value: { view: 'session', id: 's1' } },
      ...extra,
    ],
    initialState,
  );
}

/**
 * @param {import('../../../src/web/js/lib/state.js').Action[]} [extra]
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
    { type: 'route/changed', value: { view: 'session', id: 'n1' } },
    ...extra,
  ]);
}
