import { afterEach, beforeEach, mock } from 'node:test';

import { event, resetCounter } from '../helpers/wire-events.js';
import { all, installDom, one } from './dom.js';
import { run, sessionState } from './state.js';

installDom();

const { createTranscriptView } = await import('../../../src/web/js/ui/transcript-view.js');

/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */
/** @typedef {import('../../../src/protocol.js').SessionEvent} SessionEvent */

/** @type {string[]} */
export let calls;
/** @type {ReturnType<typeof createTranscriptView>} */
export let view;
let sendNowTaken = true;

/** Makes the server refuse to send a queued message now */
export function refuseSendNow() {
  sendNowTaken = false;
}

/**
 * @param {SessionEvent[]} events
 * @param {AppState} [start]
 * @param {string} [sessionId]
 * @returns {AppState}
 */
export const withEvents = (events, start = sessionState(), sessionId = 's1') =>
  run(
    [
      {
        type: 'stream/events',
        sessionId,
        entries: events.map((entry) => ({ event: entry, frameId: `f${entry.seq}` })),
      },
    ],
    start,
  );

/**
 * The stream has sent all of the session's history
 * @param {AppState} state
 */
export const replayed = (state) => run([{ type: 'stream/replayed', sessionId: 's1' }], state);

/** @param {number} count */
export const notices = (count) =>
  Array.from({ length: count }, (_slot, index) =>
    event('notice', { level: 'info', text: `note ${index}` }),
  );

export const items = () => one(view.el, '.items');
export const rows = () => all(items(), 'div');
export const earlier = () => one(view.el, '.show-earlier');
export const working = () => one(view.el, '.working');
export const pill = () => one(view.el, '.new-pill');
export const scroller = () => one(view.el, '.transcript');

export function setupTranscriptView() {
  beforeEach(() => {
    installDom();
    resetCounter();
    calls = [];
    sendNowTaken = true;
    view = createTranscriptView({
      actions: {
        newSession: () => calls.push('new'),
        openSession: (sessionId) => calls.push(`open ${sessionId}`),
        retryHistory: (sessionId) => calls.push(`retry ${sessionId}`),
        openImage: (sessionId, uuid, index, label) =>
          calls.push(`image ${sessionId} ${uuid} ${index} ${label}`),
        fork: async (sessionId, upToMessageId) => {
          calls.push(`fork ${sessionId} ${upToMessageId}`);
        },
        sendNow: async (sessionId, uuid) => {
          calls.push(`sendNow ${sessionId} ${uuid}`);
          return sendNowTaken;
        },
        writeShellCommand: (command) => calls.push(`shell ${command}`),
      },
    });
  });

  afterEach(() => mock.timers.reset());
}

/** The reader scrolls away from the bottom */
export function scrollUp() {
  scroller().scrollTop = 0;
  scroller().dispatchEvent(/** @type {any} */ ({ type: 'scroll' }));
}
