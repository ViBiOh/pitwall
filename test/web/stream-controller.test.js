import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { initialState } from '../../src/web/js/lib/state.js';
import { createStreamController, needsNewStream } from '../../src/web/js/lib/stream-controller.js';
import { summary } from './helpers/wire-events.js';

/** @typedef {Parameters<Parameters<typeof createStreamController>[0]['open']>[0]} Options */

function setup() {
  let state = { ...initialState };
  /** @type {{options: Options, closed: boolean}[]} */
  const opened = [];
  /** @type {unknown[]} */
  const dispatched = [];
  /** @type {string[]} */
  const log = [];
  const controller = createStreamController({
    getState: () => state,
    dispatch: (action) => dispatched.push(action),
    open: (options) => {
      const entry = { options, closed: false };
      opened.push(entry);
      return {
        close() {
          entry.closed = true;
        },
      };
    },
    flushFeed: () => log.push('flush'),
    onFrame: (frame) => log.push(`frame:${frame.event}`),
    onUnauthorized: () => log.push('unauthorized'),
  });
  return {
    controller,
    opened,
    dispatched,
    log,
    /** @param {Partial<typeof initialState>} patch */
    set(patch) {
      state = { ...state, ...patch };
    },
  };
}

/** @param {string} sessionId */
const session = (sessionId) => summary({ id: sessionId });

describe('createStreamController', () => {
  it('opens a stream for the home view and keeps it', () => {
    const { controller, opened } = setup();
    controller.sync();
    controller.sync();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].options.sessionId, null);
    assert.equal(opened[0].options.lastEventId, null);
    assert.equal(controller.session(), null);
  });

  it('follows the open session from its last event', () => {
    const { controller, opened, set } = setup();
    set({ route: { view: 'session', id: 's1' }, lastEventIds: { s1: '42' } });
    controller.sync();
    assert.equal(opened[0].options.sessionId, 's1');
    assert.equal(opened[0].options.lastEventId, '42');
    assert.equal(controller.session(), 's1');
  });

  it('swaps the stream when the route changes, flushing the feed first', () => {
    const { controller, opened, log, set } = setup();
    controller.sync();
    set({ route: { view: 'session', id: 's1' } });
    controller.sync();
    assert.equal(opened.length, 2);
    assert.equal(opened[0].closed, true);
    assert.equal(opened[1].closed, false);
    assert.deepEqual(log, ['flush', 'flush']);
  });

  const traces = {
    'the panel is open on a live session': { sessions: [session('s1')], want: true },
    'the panel is open on a session that is not live': { sessions: [], want: false },
  };
  for (const [name, { sessions, want }] of Object.entries(traces)) {
    it(`asks for the trace when ${name}`, { concurrency: true }, () => {
      const { controller, opened, set } = setup();
      set({
        route: { view: 'session', id: 's1' },
        sessions,
        ui: { ...initialState.ui, activityOpen: true },
      });
      controller.sync();
      assert.equal(opened[0].options.trace, want);
    });
  }

  it('drops what a replaced stream still delivers', () => {
    const { controller, opened, dispatched, log, set } = setup();
    controller.sync();
    set({ route: { view: 'session', id: 's1' } });
    controller.sync();
    log.length = 0;
    const [stale, current] = opened.map((entry) => entry.options);
    stale.onFrame({ event: 'old', data: '', id: '' });
    stale.onState('open');
    current.onFrame({ event: 'new', data: '', id: '' });
    current.onState('reconnecting');
    assert.deepEqual(log, ['frame:new']);
    assert.deepEqual(dispatched, [{ type: 'connection/changed', value: 'reconnecting' }]);
  });

  it('hands an unauthorized stream to the owner instead of the store', () => {
    const { controller, opened, dispatched, log } = setup();
    controller.sync();
    opened[0].options.onState('unauthorized');
    assert.deepEqual(log, ['flush', 'unauthorized']);
    assert.deepEqual(dispatched, []);
  });

  it('reopens a stream whose session ended once it is live again', () => {
    const { controller, opened, set } = setup();
    set({ route: { view: 'session', id: 's1' }, sessions: [] });
    controller.sync();
    controller.markGone();
    controller.sync();
    assert.equal(opened.length, 1);
    set({ sessions: [session('s1')] });
    controller.sync();
    assert.equal(opened.length, 2);
  });

  it('restart opens a new stream even when nothing changed', () => {
    const { controller, opened } = setup();
    controller.sync();
    controller.restart();
    assert.equal(opened.length, 2);
    assert.equal(opened[0].closed, true);
  });

  it('reset closes the stream, forgets the session and silences it', () => {
    const { controller, opened, dispatched, log, set } = setup();
    set({ route: { view: 'session', id: 's1' } });
    controller.sync();
    log.length = 0;
    controller.reset();
    assert.equal(opened[0].closed, true);
    assert.equal(controller.session(), null);
    opened[0].options.onFrame({ event: 'late', data: '', id: '' });
    opened[0].options.onState('open');
    assert.deepEqual(log, []);
    assert.deepEqual(dispatched, []);
    controller.sync();
    assert.equal(opened.length, 2);
  });
});

describe('needsNewStream', () => {
  /** @typedef {Parameters<typeof needsNewStream>} StreamArgs */
  /** @type {StreamArgs[0]} */
  const steady = { open: true, sessionId: 'a', trace: false, gone: false };
  /** @type {StreamArgs[1]} */
  const same = { sessionId: 'a', trace: false };
  /** @type {Record<string, [StreamArgs[0], StreamArgs[1], string[], boolean]>} */
  const cases = {
    'nothing changed': [steady, same, ['a'], false],
    'no stream yet': [{ ...steady, open: false }, same, [], true],
    'another session on screen': [steady, { ...same, sessionId: 'b' }, ['a', 'b'], true],
    'trace toggled': [steady, { ...same, trace: true }, ['a'], true],
    'gone and still gone': [{ ...steady, gone: true }, same, [], false],
    'gone, then resumed': [{ ...steady, gone: true }, same, ['a'], true],
    'home view after a gone session': [
      { ...steady, sessionId: null, gone: true },
      { sessionId: null, trace: false },
      ['a'],
      false,
    ],
  };
  for (const [name, [current, wanted, liveIds, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(needsNewStream(current, wanted, liveIds), want));
  }
});
