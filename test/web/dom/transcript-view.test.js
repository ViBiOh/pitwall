import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { event, summary } from '../helpers/wire-events.js';
import { installDom, one } from './dom.js';
import { run, sessionState, unstartedState } from './state.js';
import { transcriptFromEvents } from '../../../src/web/js/lib/transcript.js';
import {
  calls,
  earlier,
  notices,
  pill,
  replayed,
  rows,
  scrollUp,
  scroller,
  setupTranscriptView,
  view,
  withEvents,
  working,
} from './transcript-harness.js';

installDom();
const { TRANSCRIPT_RENDER_WINDOW, TRANSCRIPT_SHOW_EARLIER } =
  await import('../../../src/web/js/constants.js');

/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */
/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */
/** @typedef {import('../../../src/protocol.js').SessionEvent} SessionEvent */

setupTranscriptView();

describe('transcript view screens', () => {
  it('offers a new session and the recent ones on the home view', () => {
    const state = run(
      [
        { type: 'route/changed', value: { view: 'home' } },
        {
          type: 'past/loaded',
          cwd: null,
          archived: false,
          items: [
            {
              id: 'p1',
              harness: 'claude',
              cwd: '/work',
              title: 'Old chat',
              lastModified: 1,
              createdAt: null,
              gitBranch: null,
              recentlyActive: false,
              archived: false,
            },
          ],
          hasMore: false,
          nextOffset: 1,
          append: false,
        },
      ],
      sessionState(),
    );
    view.update(state);
    one(view.el, 'button.primary').click();
    one(one(view.el, '.home-recent'), '.row-button').click();
    assert.deepEqual(calls, ['new', 'open p1']);
  });

  const greetings = [
    { theme: 'default', greeting: null, name: 'pitwall' },
    { theme: 'hud', greeting: 'Hello sir', name: 'JARVIS' },
    { theme: 'snow', greeting: null, name: 'pitwall' },
    { theme: 'gone', greeting: null, name: 'pitwall' },
  ];
  for (const { theme, greeting, name } of greetings) {
    it(`greets on the home view with the ${theme} theme`, () => {
      view.update(
        run(
          [
            { type: 'route/changed', value: { view: 'home' } },
            { type: 'theme/changed', value: theme },
          ],
          sessionState(),
        ),
      );
      assert.equal(view.el.querySelector('.theme-greeting')?.textContent ?? null, greeting);
      assert.equal(one(view.el, 'h1.wordmark').textContent, name);
    });
  }

  it('shows a prompt for a session nothing was sent to, until it fails', () => {
    view.update(unstartedState());
    assert.match(working().textContent, /Start a new session below/);
    view.update(
      unstartedState([
        {
          type: 'stream/sessions',
          sessions: [summary({ id: 'n1', started: false, status: 'failed' })],
        },
      ]),
    );
    assert.doesNotMatch(working().textContent, /Start a new session below/);
  });

  it('shows loading for a past session that is not loaded yet', () => {
    view.update(
      run([{ type: 'route/changed', value: { view: 'session', id: 'p9' } }], sessionState()),
    );
    assert.match(working().textContent, /Loading/);
  });

  it('shows why a past session failed to load and retries on request', () => {
    view.update(
      run(
        [
          { type: 'route/changed', value: { view: 'session', id: 'p9' } },
          { type: 'history/loading', sessionId: 'p9' },
          { type: 'history/loaded', sessionId: 'p9', value: { error: 'Could not read it' } },
        ],
        sessionState(),
      ),
    );
    assert.match(working().textContent, /Could not read it/);
    one(working(), 'button').click();
    assert.deepEqual(calls, ['retry p9']);
  });
});

describe('transcript view window', () => {
  const total = TRANSCRIPT_RENDER_WINDOW + 50;

  it('draws everything of a short transcript with no control', () => {
    view.update(withEvents(notices(10)));
    assert.equal(rows().length, 10);
    assert.equal(earlier().hidden, true);
  });

  it('draws only the latest window of a long one and says how much is hidden', () => {
    view.update(withEvents(notices(total)));
    assert.equal(rows().length, TRANSCRIPT_RENDER_WINDOW);
    assert.equal(earlier().hidden, false);
    assert.match(earlier().textContent, /\(50 hidden\)/);
    assert.match(rows()[0].textContent, /note 50$/);
    assert.match(rows().at(-1).textContent, new RegExp(`note ${total - 1}$`));
  });

  it('shows earlier messages in steps, down to the start', () => {
    view.update(withEvents(notices(total)));
    earlier().click();
    assert.equal(rows().length, total);
    assert.equal(earlier().hidden, true);
    assert.match(rows()[0].textContent, /note 0$/);
  });

  it('widens by one step at a time when much is hidden', () => {
    const long = TRANSCRIPT_RENDER_WINDOW + TRANSCRIPT_SHOW_EARLIER * 3;
    view.update(withEvents(notices(long)));
    earlier().click();
    assert.equal(rows().length, TRANSCRIPT_RENDER_WINDOW + TRANSCRIPT_SHOW_EARLIER);
    assert.match(earlier().textContent, new RegExp(`\\(${TRANSCRIPT_SHOW_EARLIER * 2} hidden\\)`));
  });

  it('keeps the same first row while new messages arrive', () => {
    const state = withEvents(notices(total));
    view.update(state);
    const first = rows()[0].textContent;
    view.update(withEvents(notices(5), state));
    assert.equal(rows()[0].textContent, first);
    assert.equal(rows().length, TRANSCRIPT_RENDER_WINDOW + 5);
  });

  it('starts at the latest window again for another session', () => {
    const state = withEvents(notices(total));
    view.update(state);
    earlier().click();
    const other = run(
      [{ type: 'stream/sessions', sessions: [summary(), summary({ id: 's2' })] }],
      withEvents(notices(total), state, 's2'),
    );
    view.update(run([{ type: 'route/changed', value: { view: 'session', id: 's2' } }], other));
    assert.equal(rows().length, TRANSCRIPT_RENDER_WINDOW);
  });
});

describe('transcript view updates', () => {
  it('does not touch the rows when the state it draws from did not change', () => {
    const state = withEvents(notices(5));
    view.update(state);
    const before = rows();
    view.update({ ...state });
    assert.deepEqual(rows(), before);
  });

  it('adds new items without rebuilding the old ones', () => {
    const state = withEvents(notices(5));
    view.update(state);
    const before = rows();
    view.update(withEvents(notices(1), state));
    assert.equal(rows().length, 6);
    assert.deepEqual(rows().slice(0, 5), before);
  });

  it('shows a new messages pill when the reader is scrolled up, and clears it on click', () => {
    Object.defineProperty(scroller(), 'scrollHeight', { value: 1000, configurable: true });
    const state = replayed(withEvents(notices(3)));
    view.update(state);
    scrollUp();
    view.update(withEvents(notices(1), state));
    assert.equal(pill().hidden, false);
    pill().click();
    assert.equal(pill().hidden, true);
    assert.equal(scroller().scrollTop, 1000);
  });

  it('brings a reader who scrolled up to the bottom when a message is sent', () => {
    Object.defineProperty(scroller(), 'scrollHeight', { value: 1000, configurable: true });
    const state = replayed(
      withEvents([
        event('user', { uuid: 'u1', text: 'first' }),
        event('text', { blockId: 'b0', parentToolUseId: null, uuid: 'a0', text: 'answered' }),
        ...notices(3),
      ]),
    );
    view.update(state);
    scrollUp();
    view.update(withEvents(notices(1), state));
    assert.equal(scroller().scrollTop, 0);

    view.update(withEvents([event('user', { uuid: 'u2', text: 'second' })], state));
    assert.equal(scroller().scrollTop, 1000);
    assert.equal(pill().hidden, true);
  });

  it('keeps a live session at the bottom while its history replays, and no longer after', () => {
    Object.defineProperty(scroller(), 'scrollHeight', { value: 1000, configurable: true });
    const first = withEvents(notices(3));
    view.update(first);
    scroller().scrollTop = 500;
    const more = withEvents(notices(2), first);
    view.update(more);
    assert.equal(scroller().scrollTop, 1000, 'the replay goes on below');
    scroller().scrollTop = 500;
    const done = replayed(more);
    view.update(done);
    assert.equal(scroller().scrollTop, 1000, 'the end of the replay lands at the bottom');
    scroller().scrollTop = 500;
    view.update(withEvents(notices(1), done));
    assert.equal(scroller().scrollTop, 500);
  });

  it('keeps a reader at the bottom through the turn of a send, but never follows streaming text', () => {
    Object.defineProperty(scroller(), 'scrollHeight', { value: 1000, configurable: true });
    const AT_BOTTOM = 900;
    const ABOVE = 500;
    /** @param {string} toolUseId */
    const tool = (toolUseId) =>
      event('tool_use', {
        toolUseId,
        parentToolUseId: null,
        uuid: `u-${toolUseId}`,
        name: 'Bash',
        input: { command: 'ls' },
      });
    const opened = replayed(withEvents(notices(3)));
    view.update(opened);
    const sent = withEvents([event('user', { uuid: 'u1', text: 'question' })], opened);
    const working = run(
      [{ type: 'stream/sessions', sessions: [summary({ status: 'running' })] }],
      sent,
    );
    const firstTool = withEvents([tool('t1')], working);
    const secondTool = withEvents([tool('t2')], firstTool);
    const streaming = withEvents(
      [event('text_delta', { blockId: 'b1', parentToolUseId: null, text: 'Let me' })],
      secondTool,
    );
    const settled = withEvents(
      [event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'a1', text: 'Let me look' })],
      streaming,
    );
    const thirdTool = withEvents([tool('t3')], settled);
    const fourthTool = withEvents([tool('t4')], thirdTool);
    const ended = withEvents([event('turn_end', { ok: true, subtype: 'success' })], fourthTool);
    const steps = [
      { name: 'the message is sent', state: sent, from: ABOVE, to: 1000 },
      { name: 'Working… appears', state: working, from: AT_BOTTOM, to: 1000 },
      { name: 'a tool runs', state: firstTool, from: AT_BOTTOM, to: 1000 },
      { name: 'a reader who scrolled up is left alone', state: secondTool, from: ABOVE, to: ABOVE },
      { name: 'streaming text is not followed', state: streaming, from: AT_BOTTOM, to: AT_BOTTOM },
      { name: 'the next tool is', state: thirdTool, from: AT_BOTTOM, to: 1000 },
      {
        name: 'a tool after text that went far below is, for a reader who stayed put',
        state: fourthTool,
        from: 1000,
        height: 2000,
        to: 2000,
      },
      { name: 'the end of the turn is', state: ended, from: 1900, height: 2000, to: 2000 },
      {
        name: 'nothing after the turn is',
        state: withEvents(notices(1), ended),
        from: 1900,
        height: 2000,
        to: 1900,
      },
    ];
    for (const { name, state, from, height = 1000, to } of steps) {
      Object.defineProperty(scroller(), 'scrollHeight', { value: height, configurable: true });
      scroller().scrollTop = from;
      view.update(state);
      assert.equal(scroller().scrollTop, to, name);
    }
  });

  it('opens a session at the bottom, then leaves the view where it is as a reply streams in', () => {
    Object.defineProperty(scroller(), 'scrollHeight', { value: 1000, configurable: true });
    const state = replayed(withEvents(notices(3)));
    view.update(state);
    assert.equal(scroller().scrollTop, 1000, 'opened at the bottom');
    // Where a reader typing below a reply sits once the reply outgrows the screen
    scroller().scrollTop = 500;
    view.update(withEvents(notices(1), state));
    assert.equal(scroller().scrollTop, 500);
    assert.equal(pill().hidden, false);
  });

  it('shows no pill while the new content still fits at the bottom', () => {
    const state = withEvents(notices(3));
    view.update(state);
    view.update(withEvents(notices(1), state));
    assert.equal(pill().hidden, true);
  });

  it('draws the history transcript of a session that is no longer live', () => {
    const ended = run(
      [
        { type: 'stream/sessions', sessions: [] },
        { type: 'history/loading', sessionId: 's1' },
        {
          type: 'history/loaded',
          sessionId: 's1',
          value: transcriptFromEvents('s1', notices(2), false, '/work', null),
        },
      ],
      withEvents(notices(2)),
    );
    view.update(ended);
    assert.equal(rows().length, 2);
  });
});

describe('transcript view live region', () => {
  const status = (/** @type {SessionEvent[]} */ events, /** @type {string} */ state) =>
    run(
      [{ type: 'stream/sessions', sessions: [summary({ status: /** @type {any} */ (state) })] }],
      withEvents(events),
    );

  it('is a status region', () => {
    assert.equal(working().getAttribute('role'), 'status');
  });

  it('says what the session is doing', () => {
    view.update(status(notices(1), 'running'));
    assert.match(working().textContent, /Working/);
    view.update(status(notices(1), 'awaiting'));
    assert.match(working().textContent, /Waiting for your answer/);
    view.update(status(notices(1), 'idle'));
    assert.equal(working().textContent, '');
  });

  it('is rewritten only when the status changes', () => {
    view.update(status(notices(1), 'running'));
    const before = working().childNodes[0];
    view.update(status(notices(2), 'running'));
    assert.equal(working().childNodes[0], before);
  });

  it('clears what the previous view showed when the next one is idle', () => {
    const running = status(notices(1), 'running');
    /** @type {Record<string, AppState>} */
    const cases = {
      'another live session': withEvents(
        notices(1),
        run(
          [
            {
              type: 'stream/sessions',
              sessions: [summary({ status: 'running' }), summary({ id: 's2', status: 'idle' })],
            },
            { type: 'route/changed', value: { view: 'session', id: 's2' } },
          ],
          running,
        ),
        's2',
      ),
      'a past session that finished loading': run(
        [
          { type: 'route/changed', value: { view: 'session', id: 'p9' } },
          { type: 'history/loading', sessionId: 'p9' },
          {
            type: 'history/loaded',
            sessionId: 'p9',
            value: transcriptFromEvents('p9', notices(1), false, '/work', null),
          },
        ],
        running,
      ),
    };
    for (const [name, next] of Object.entries(cases)) {
      view.update(running);
      assert.match(working().textContent, /Working/, name);
      view.update(next);
      assert.equal(working().textContent, '', name);
    }
  });

  it('clears the loading message once the transcript arrives', () => {
    const loading = run(
      [
        { type: 'route/changed', value: { view: 'session', id: 'p9' } },
        { type: 'history/loading', sessionId: 'p9' },
      ],
      sessionState(),
    );
    view.update(loading);
    assert.match(working().textContent, /Loading/);
    view.update(
      run(
        [
          {
            type: 'history/loaded',
            sessionId: 'p9',
            value: transcriptFromEvents('p9', notices(1), false, '/work', null),
          },
        ],
        loading,
      ),
    );
    assert.equal(working().textContent, '');
  });

  it('stays quiet while text streams', () => {
    view.update(
      status([event('text_delta', { blockId: 'b', parentToolUseId: null, text: 'x' })], 'running'),
    );
    assert.equal(working().textContent, '');
  });
});
