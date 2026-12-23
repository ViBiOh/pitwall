import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createFeed, pastListKey } from '../../src/web/js/lib/feed.js';
import { initialState } from '../../src/web/js/lib/state.js';
import { event, summary } from './helpers/wire-events.js';
import { serverInfo } from './helpers/server-info.js';

/** @typedef {import('../../src/web/js/lib/state.js').Action} Action */
/** @typedef {import('../../src/web/js/lib/state.js').AppState} AppState */

/** @type {string[]} */
let log;
/** @type {Action[]} */
let actions;
/** @type {(() => void)[]} */
let scheduled;
/** @type {AppState} */
let state;
/** @type {string|null} */
let followed;
/** @type {string|null} */
let open;
/** @type {boolean} */
let hidden;
/** @type {string[]} */
let past;
/** @type {ReturnType<typeof createFeed>} */
let feed;
/** @type {boolean} */
let notifyThrows;

/**
 * @param {string} name
 * @param {unknown} data
 * @param {string} [frameId]
 */
const frame = (name, data, frameId = '') => ({
  event: name,
  data: JSON.stringify(data),
  id: frameId,
});

/** @param {Partial<AppState>} overrides */
const seen = (overrides = {}) => ({
  ...initialState,
  info: serverInfo(),
  snapshot: /** @type {const} */ ('seen'),
  notify: /** @type {const} */ ('on'),
  ...overrides,
});

beforeEach(() => {
  log = [];
  actions = [];
  scheduled = [];
  state = initialState;
  followed = 's1';
  open = 's1';
  hidden = false;
  past = [];
  notifyThrows = false;
  feed = createFeed({
    getState: () => state,
    dispatch: (action) => {
      if (
        action.type === 'stream/events' &&
        action.entries.some((entry) => /** @type {any} */ (entry.event).type === 'boom')
      ) {
        throw new Error('malformed event');
      }
      actions.push(action);
      log.push(`dispatch ${action.type}`);
    },
    schedule: (flush) => scheduled.push(flush),
    followedSession: () => followed,
    markGone: () => log.push('markGone'),
    openSessionId: () => open,
    isHidden: () => hidden,
    announce: (text) => log.push(`announce ${text}`),
    notify: (item) => {
      log.push(`notify ${item.kind}`);
      if (notifyThrows) {
        throw new Error('refused');
      }
    },
    afterSessions: () => log.push('afterSessions'),
    loadPast: () => past.push('load'),
    afterGone: () => log.push('afterGone'),
  });
});

const types = () => actions.map((action) => action.type);

describe('feed batching', () => {
  it('schedules one flush for many events and hands them over together', () => {
    feed.handleFrame(frame('event', event('text_delta', { text: 'a' }), '1'));
    feed.handleFrame(frame('event', event('text_delta', { text: 'b' }), '2'));
    assert.equal(scheduled.length, 1);
    assert.deepEqual(actions, []);
    scheduled[0]();
    assert.equal(actions.length, 1);
    const first = /** @type {any} */ (actions[0]);
    assert.equal(first.type, 'stream/events');
    assert.deepEqual(
      first.entries.map((/** @type {any} */ entry) => entry.frameId),
      ['1', '2'],
    );
  });

  it('loses only the malformed event of a batch and reports the error', () => {
    feed.handleFrame(frame('event', event('text_delta', { text: 'a' }), '1'));
    feed.handleFrame(frame('event', { type: 'boom' }, '2'));
    feed.handleFrame(frame('event', event('text_delta', { text: 'c' }), '3'));
    assert.throws(() => scheduled[0](), /malformed event/);
    const delivered = actions.flatMap((action) =>
      action.type === 'stream/events' ? action.entries.map((entry) => entry.frameId) : [],
    );
    assert.deepEqual(delivered, ['1', '3']);
  });

  it('still handles the frame that flushes a malformed event, then reports', () => {
    feed.handleFrame(frame('event', { type: 'boom' }, '1'));
    assert.throws(
      () => feed.handleFrame(frame('tasks', { sessionId: 's1', tasks: [] })),
      /malformed event/,
    );
    assert.deepEqual(types(), ['stream/tasks', 'stream/replayed']);
  });

  it('does not report an old failure on the next flush', () => {
    feed.handleFrame(frame('event', { type: 'boom' }, '1'));
    assert.throws(() => scheduled[0](), /malformed event/);
    feed.handleFrame(frame('event', event('text_delta', { text: 'a' }), '2'));
    assert.doesNotThrow(() => scheduled[1]());
  });

  it('schedules again after a flush', () => {
    feed.handleFrame(frame('event', event('text_delta', { text: 'a' })));
    scheduled[0]();
    feed.handleFrame(frame('event', event('text_delta', { text: 'b' })));
    assert.equal(scheduled.length, 2);
  });

  it('keeps a reset between the events before and after it', () => {
    feed.handleFrame(frame('event', event('text_delta', { text: 'old' }), '1'));
    feed.handleFrame(frame('reset', { sessionId: 's1', lastEventId: '5', events: [] }));
    feed.handleFrame(frame('event', event('text_delta', { text: 'new' }), '6'));
    scheduled[0]();
    assert.deepEqual(types(), ['stream/events', 'stream/reset', 'stream/events']);
  });

  it('puts trace lines ahead of the events of the same segment', () => {
    feed.handleFrame(frame('event', event('text_delta', { text: 'a' })));
    feed.handleFrame(frame('trace', { sessionId: 's1', entry: { seq: 1 } }));
    scheduled[0]();
    assert.deepEqual(types(), ['stream/trace', 'stream/events']);
  });

  it('flushes what is queued before any other frame', () => {
    feed.handleFrame(frame('event', event('text_delta', { text: 'a' })));
    feed.handleFrame(frame('tasks', { sessionId: 's1', tasks: [] }));
    assert.deepEqual(types(), ['stream/events', 'stream/tasks', 'stream/replayed']);
  });

  it('marks the followed session replayed at its tasks frame, which ends the replay', () => {
    feed.handleFrame(frame('tasks', { sessionId: 's1', tasks: [] }));
    assert.deepEqual(actions.at(-1), { type: 'stream/replayed', sessionId: 's1' });
  });

  it('drops events when no session is followed', () => {
    followed = null;
    feed.handleFrame(frame('event', event('text_delta', { text: 'a' })));
    assert.equal(scheduled.length, 0);
  });

  it('forgets queued frames on reset', () => {
    feed.handleFrame(frame('event', event('text_delta', { text: 'a' })));
    feed.reset();
    scheduled[0]();
    assert.deepEqual(actions, []);
  });

  it('ignores a frame that is not JSON', () => {
    feed.handleFrame({ event: 'sessions', data: '{oops', id: '' });
    assert.deepEqual(actions, []);
  });
});

describe('feed frames', () => {
  const cases = new Map([
    [
      'hello',
      {
        send: frame('hello', { bootId: 'b', protocol: 2, version: '1' }),
        want: { type: 'stream/hello', bootId: 'b', protocol: 2, version: '1' },
      },
    ],
    [
      'progress of the followed session',
      {
        send: frame('progress', { summary: 'x' }),
        want: { type: 'stream/progress', sessionId: 's1', data: { summary: 'x' } },
      },
    ],
    [
      'tasks',
      {
        send: frame('tasks', { sessionId: 's2', tasks: [] }),
        want: { type: 'stream/tasks', sessionId: 's2', tasks: [] },
      },
    ],
    [
      'mcp',
      {
        send: frame('mcp', { sessionId: 's2', servers: [] }),
        want: { type: 'stream/mcp', sessionId: 's2', servers: [] },
      },
    ],
    [
      'models',
      {
        send: frame('models', { sessionId: 's2', models: [] }),
        want: { type: 'stream/models', sessionId: 's2', models: [] },
      },
    ],
  ]);
  for (const [name, { send, want }] of cases) {
    it(name, () => {
      feed.handleFrame(send);
      assert.deepEqual(actions, [want]);
    });
  }

  it('ignores progress when no session is followed', () => {
    followed = null;
    feed.handleFrame(frame('progress', { summary: 'x' }));
    assert.deepEqual(actions, []);
  });

  it('marks the followed session gone and tells the screen', () => {
    feed.handleFrame(frame('session_gone', { sessionId: 's1' }));
    assert.deepEqual(log, ['markGone', 'dispatch stream/gone', 'afterGone']);
  });

  it('leaves the stream alone when another session ended', () => {
    feed.handleFrame(frame('session_gone', { sessionId: 's2' }));
    assert.deepEqual(log, ['dispatch stream/gone', 'afterGone']);
  });
});

describe('feed sessions', () => {
  const finished = [summary({ id: 's1', turns: 1, status: 'idle' })];
  const running = [summary({ id: 's1', turns: 0, status: 'running' })];

  it('updates the list before it notifies', () => {
    state = seen({ sessions: running });
    open = null;
    feed.handleFrame(frame('sessions', { sessions: finished, historyRevision: 0 }));
    assert.deepEqual(log, [
      'dispatch stream/sessions',
      'announce Claude Code finished',
      'notify done',
      'dispatch attention/added',
      'afterSessions',
    ]);
  });

  it('survives a notification the browser refuses', () => {
    state = seen({ sessions: running });
    open = null;
    notifyThrows = true;
    feed.handleFrame(frame('sessions', { sessions: finished, historyRevision: 0 }));
    assert.deepEqual(types(), ['stream/sessions', 'attention/added']);
    assert.ok(log.includes('afterSessions'));
  });

  it('stays quiet about the session on screen while the tab is visible', () => {
    state = seen({ sessions: running });
    feed.handleFrame(frame('sessions', { sessions: finished, historyRevision: 0 }));
    assert.deepEqual(types(), ['stream/sessions']);
    assert.ok(!log.includes('notify done'));
    assert.ok(log.includes('announce Claude Code finished'));
  });

  it('notifies about the session on screen while the tab is hidden', () => {
    state = seen({ sessions: running });
    hidden = true;
    feed.handleFrame(frame('sessions', { sessions: finished, historyRevision: 0 }));
    assert.deepEqual(types(), ['stream/sessions', 'attention/added']);
  });

  it('does not notify when notifications are off', () => {
    state = seen({ sessions: running, notify: 'off' });
    open = null;
    feed.handleFrame(frame('sessions', { sessions: finished, historyRevision: 0 }));
    assert.ok(!log.some((line) => line.startsWith('notify')));
    assert.deepEqual(types(), ['stream/sessions', 'attention/added']);
  });

  it('treats the first snapshot as a baseline', () => {
    state = seen({ snapshot: 'none', sessions: [] });
    open = null;
    feed.handleFrame(frame('sessions', { sessions: finished, historyRevision: 0 }));
    assert.deepEqual(types(), ['stream/sessions']);
  });

  it('does not announce a failure on top of the notification', () => {
    state = seen({ sessions: running });
    open = null;
    feed.handleFrame(
      frame('sessions', {
        sessions: [summary({ id: 's1', status: 'failed', error: 'boom' })],
        historyRevision: 0,
      }),
    );
    assert.ok(!log.some((line) => line.startsWith('announce')));
    assert.ok(log.includes('notify failed'));
  });

  it('passes the plan quota on with the sessions', () => {
    const quota = { fiveHour: { percent: 42, resetsAt: null }, week: null, models: [] };
    feed.handleFrame(frame('sessions', { sessions: [], historyRevision: 0, quota }));
    assert.deepEqual(actions[0], { type: 'stream/sessions', sessions: [], quota });
  });
});

describe('feed past list', () => {
  /**
   * @param {string[]} ids
   * @param {number} revision
   */
  const send = (ids, revision) =>
    feed.handleFrame(
      frame('sessions', {
        sessions: ids.map((sessionId) => summary({ id: sessionId })),
        historyRevision: revision,
      }),
    );

  it('loads once for an unchanged list', () => {
    send(['s1'], 0);
    send(['s1'], 0);
    assert.equal(past.length, 1);
  });

  const changes = new Map([
    ['a session appears', { first: ['s1'], second: ['s1', 's2'], rev1: 0, rev2: 0 }],
    ['the history revision grows', { first: ['s1'], second: ['s1'], rev1: 0, rev2: 1 }],
  ]);
  for (const [name, { first, second, rev1, rev2 }] of changes) {
    it(`loads again when ${name}`, () => {
      send(first, rev1);
      send(second, rev2);
      assert.equal(past.length, 2);
    });
  }

  it('loads again after a reset, as a new sign in needs the list', () => {
    send(['s1'], 0);
    feed.reset();
    send(['s1'], 0);
    assert.equal(past.length, 2);
  });
});

describe('pastListKey', () => {
  const live = (/** @type {string} */ sessionId, started = true) => ({ id: sessionId, started });
  const base = pastListKey([live('a'), live('b')], 3);

  /** @type {Record<string, [Parameters<typeof pastListKey>, boolean]>} */
  const cases = {
    'nothing changed': [[[live('a'), live('b')], 3], true],
    'another client archived or deleted a session': [[[live('a'), live('b')], 4], false],
    'a session ended or went live': [[[live('a')], 3], false],
    'the sessions came in another order': [[[live('b'), live('a')], 3], false],
    'an older server sends no revision': [[[live('a'), live('b')], undefined], false],
    'a session nothing was sent to came': [[[live('n', false), live('a'), live('b')], 3], true],
  };
  for (const [name, [args, same]] of Object.entries(cases)) {
    it(`${same ? 'keeps' : 'changes'} the key when ${name}`, () => {
      assert.equal(pastListKey(...args) === base, same);
    });
  }
});
