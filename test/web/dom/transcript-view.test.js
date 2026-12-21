import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { event, resetCounter, summary, task } from '../helpers/events.js';
import { all, installDom, one } from './dom.js';
import { run, sessionState, unstartedState } from './state.js';
import { transcriptFromEvents } from '../../../src/web/js/lib/transcript.js';

installDom();

const isColoured = (/** @type {any} */ node) => node.className.startsWith('syn-');
const { createTranscriptView } = await import('../../../src/web/js/ui/transcript-view.js');
const { STREAMING_RENDER_MS, TRANSCRIPT_RENDER_WINDOW, TRANSCRIPT_SHOW_EARLIER } =
  await import('../../../src/web/js/constants.js');

/** @typedef {import('../../../src/web/js/lib/store.js').AppState} AppState */
/** @typedef {import('../../../src/web/js/lib/store.js').Action} Action */
/** @typedef {import('../../../src/protocol.js').SessionEvent} SessionEvent */

/** @type {string[]} */
let calls;
/** @type {ReturnType<typeof createTranscriptView>} */
let view;

/**
 * @param {SessionEvent[]} events
 * @param {AppState} [start]
 * @param {string} [sessionId]
 * @returns {AppState}
 */
const withEvents = (events, start = sessionState(), sessionId = 's1') =>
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
const replayed = (state) => run([{ type: 'stream/replayed', sessionId: 's1' }], state);

/** @param {number} count */
const notices = (count) =>
  Array.from({ length: count }, (_slot, index) =>
    event('notice', { level: 'info', text: `note ${index}` }),
  );

const items = () => one(view.el, '.items');
const rows = () => all(items(), 'div');
const earlier = () => one(view.el, '.show-earlier');
const working = () => one(view.el, '.working');
const pill = () => one(view.el, '.new-pill');
const scroller = () => one(view.el, '.transcript');

beforeEach(() => {
  installDom();
  resetCounter();
  calls = [];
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
      writeShellCommand: (command) => calls.push(`shell ${command}`),
    },
  });
});

afterEach(() => mock.timers.reset());

/** The reader scrolls away from the bottom */
function scrollUp() {
  scroller().scrollTop = 0;
  scroller().dispatchEvent(/** @type {any} */ ({ type: 'scroll' }));
}

describe('transcript view screens', () => {
  it('offers a new session and the recent ones on the home view', () => {
    const state = run(
      [
        { type: 'route/changed', route: { view: 'home' } },
        {
          type: 'past/loaded',
          cwd: null,
          archived: false,
          items: [
            {
              id: 'p1',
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
            { type: 'route/changed', route: { view: 'home' } },
            { type: 'theme/changed', theme },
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
      run([{ type: 'route/changed', route: { view: 'session', id: 'p9' } }], sessionState()),
    );
    assert.match(working().textContent, /Loading/);
  });

  it('shows why a past session failed to load and retries on request', () => {
    view.update(
      run(
        [
          { type: 'route/changed', route: { view: 'session', id: 'p9' } },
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

describe('transcript view items', () => {
  it('renders the user message, the answer, a notice and the end of the turn', () => {
    view.update(
      withEvents([
        event('user', { uuid: 'u1', text: 'hello there' }),
        event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'a1', text: 'general reply' }),
        event('notice', { level: 'warn', text: 'careful now' }),
        event('turn_end', {
          ok: true,
          subtype: 'success',
          durationMs: 1500,
          costUsd: 0.1,
          numTurns: 1,
          errors: [],
        }),
      ]),
    );
    const text = items().textContent;
    assert.match(text, /hello there/);
    assert.match(text, /general reply/);
    assert.match(text, /careful now/);
    assert.match(text, /Done in 1\.5 s/);
  });

  /** @type {Map<string, {fields: Record<string, unknown>, want: string}>} */
  const turns = new Map([
    [
      'an interrupted turn',
      { fields: { ok: false, subtype: 'interrupted', errors: [] }, want: 'Interrupted' },
    ],
    [
      'a failed turn',
      {
        fields: { ok: false, subtype: 'error_during_execution', errors: ['boom'] },
        want: 'Error: boom',
      },
    ],
    [
      'a failed turn without a message',
      {
        fields: { ok: false, subtype: 'error_max_turns', errors: [] },
        want: 'Error: error_max_turns',
      },
    ],
  ]);
  for (const [name, { fields, want }] of turns) {
    it(`labels ${name}`, () => {
      view.update(
        withEvents([event('turn_end', { durationMs: 1, costUsd: 0, numTurns: 1, ...fields })]),
      );
      assert.equal(one(items(), '.turn-meta').textContent, want);
    });
  }

  it('shows the tasks still running after the latest turn only', () => {
    const turn = (/** @type {string} */ tag) =>
      event('turn_end', {
        ok: true,
        subtype: 'success',
        durationMs: 1,
        costUsd: 0,
        numTurns: 1,
        errors: [],
        tag,
      });
    const state = run(
      [
        {
          type: 'stream/sessions',
          sessions: [summary({ status: 'background', backgroundTasks: 2 })],
        },
      ],
      withEvents([turn('one'), turn('two')]),
    );
    view.update(state);
    assert.equal(all(items(), '.turn-background').length, 1);
  });

  it('shows a tool as running in the background until its task leaves the list', () => {
    const launched = withEvents([
      event('tool_use', {
        toolUseId: 't1',
        parentToolUseId: null,
        uuid: 'u1',
        name: 'Agent',
        input: { description: 'Explore', prompt: 'look' },
      }),
      event('tool_result', {
        toolUseId: 't1',
        uuid: 'r1',
        isError: false,
        text: 'launched',
        patch: null,
        backgroundTaskId: 'a1',
      }),
    ]);
    const running = run(
      [
        {
          type: 'stream/tasks',
          sessionId: 's1',
          tasks: [task({ taskId: 'a1', kind: 'subagent' })],
        },
      ],
      launched,
    );
    view.update(running);
    const shown = one(items(), '.tool-card');
    assert.ok(shown.classList.contains('tool-background'));
    view.update(run([{ type: 'stream/tasks', sessionId: 's1', tasks: [] }], running));
    assert.ok(one(items(), '.tool-card').classList.contains('tool-done'));
  });

  it('shows hidden characters in a user message exactly as typed, as plain text', () => {
    view.update(withEvents([event('user', { uuid: 'u1', text: '<b>bold</b> & more' })]));
    assert.equal(one(items(), '.bubble-text').textContent, '<b>bold</b> & more');
    assert.equal(items().querySelector('b'), null);
  });

  it('makes the links of a user message open in a new tab', () => {
    view.update(
      withEvents([event('user', { uuid: 'u1', text: 'read https://example.com/doc first' })]),
    );
    const link = one(one(items(), '.bubble-text'), 'a');
    assert.equal(link.getAttribute('href'), 'https://example.com/doc');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(one(items(), '.bubble-text').textContent, 'read https://example.com/doc first');
  });

  it('shows the code a user message holds as code, the rest as typed', () => {
    view.update(
      withEvents([
        event('user', {
          uuid: 'u1',
          text: 'why does `npm test` fail?\n```bash\nnpm test -- --watch\n```\nthanks',
        }),
      ]),
    );
    const bubble = one(items(), '.bubble-text');
    assert.equal(all(bubble, 'code')[0].textContent, 'npm test');
    const block = one(bubble, 'pre.bubble-code');
    assert.equal(block.textContent, 'npm test -- --watch');
    assert.ok(all(block, '.syn-function').length > 0);
    assert.equal(bubble.textContent, 'why does npm test fail?npm test -- --watchthanks');
  });

  /** @param {Record<string, unknown>} fields */
  const shellResult = (fields) =>
    event('shell_result', {
      uuid: 'c1',
      stdout: '',
      stderr: '',
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
      truncated: false,
      durationMs: 1500,
      ...fields,
    });
  const command = () => event('shell', { uuid: 'c1', command: 'ls <dir>' });
  /** @type {Record<string, {events: SessionEvent[], meta: string, status: string, stdout?: string, stderr?: string}>} */
  const shellCases = {
    'a command that waits or runs': {
      events: [command()],
      meta: 'Queued or running',
      status: 'running',
    },
    'a command that worked': {
      events: [command(), shellResult({ stdout: 'a.txt\n<b>' })],
      meta: '1.5 s',
      status: 'done',
      stdout: 'a.txt\n<b>',
    },
    'a failed command with stderr': {
      events: [command(), shellResult({ stderr: 'no such dir', exitCode: 2 })],
      meta: 'Exit code 2',
      status: 'error',
      stderr: 'no such dir',
    },
    'a timeout with cut output': {
      events: [
        command(),
        shellResult({
          stdout: 'x',
          timedOut: true,
          exitCode: null,
          truncated: true,
          durationMs: 120_000,
        }),
      ],
      meta: 'Timed out after 2m 0s · Output truncated',
      status: 'error',
      stdout: 'x',
    },
    'a cancelled command': {
      events: [command(), shellResult({ cancelled: true, exitCode: null })],
      meta: 'Cancelled',
      status: 'error',
    },
    'a command killed by a signal': {
      events: [command(), shellResult({ signal: 'SIGKILL', exitCode: null })],
      meta: 'Ended by SIGKILL · No output',
      status: 'error',
    },
  };
  for (const [name, { events, meta, status, stdout, stderr }] of Object.entries(shellCases)) {
    it(`shows ${name} as the user's own action`, () => {
      view.update(withEvents(events));
      const card = one(one(items(), '.msg-shell'), '.shell-card');
      assert.equal(one(card, '.shell-command').textContent, '!ls <dir>');
      assert.ok(all(one(card, '.shell-command'), 'span').some(isColoured));
      assert.equal(one(card, '.shell-meta').textContent, meta);
      assert.ok(one(card, '.tool-status').classList.contains(`status-${status}`));
      const outputs = all(card, 'pre.shell-output');
      assert.deepEqual(
        outputs.map((pre) => [pre.classList.contains('shell-stderr'), pre.textContent]),
        [...(stdout ? [[false, stdout]] : []), ...(stderr ? [[true, stderr]] : [])],
      );
      assert.equal(items().querySelector('.tool-card'), null);
      assert.equal(card.querySelector('b'), null);
    });
  }

  it('says a past command without a result has none recorded', () => {
    const ended = run(
      [
        { type: 'stream/sessions', sessions: [] },
        { type: 'history/loading', sessionId: 's1' },
        {
          type: 'history/loaded',
          sessionId: 's1',
          value: transcriptFromEvents(
            's1',
            [event('shell', { uuid: 'c1', command: 'ls' })],
            false,
            '/work',
          ),
        },
      ],
      sessionState(),
    );
    view.update(ended);
    assert.equal(one(items(), '.shell-meta').textContent, 'No result recorded');
  });

  it('opens a pasted image from its chip', () => {
    const images = [
      { mediaType: 'image/png', bytes: 2048 },
      { mediaType: 'image/jpeg', bytes: 4096 },
    ];
    view.update(withEvents([event('user', { uuid: 'u1', text: 'look', images })]));
    all(items(), '.attachment-chip')[1].click();
    assert.deepEqual(calls, ['image s1 u1 1 image · JPEG · 4 KB']);
  });

  it('lists attached files after the images, as chips that open nothing', () => {
    const images = [{ mediaType: 'image/png', bytes: 2048 }];
    const files = [{ name: 'ci.yml', bytes: 512 }];
    view.update(withEvents([event('user', { uuid: 'u1', text: '', images, files })]));
    const chips = all(items(), '.attachment-chip');
    assert.deepEqual(
      chips.map((chip) => [chip.tagName, chip.textContent]),
      [
        ['BUTTON', 'image · PNG · 2 KB'],
        ['SPAN', 'ci.yml · 512 B'],
      ],
    );
    assert.equal(all(items(), '.bubble-text').length, 0);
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
    view.update(run([{ type: 'route/changed', route: { view: 'session', id: 's2' } }], other));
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
          value: transcriptFromEvents('s1', notices(2), false, '/work'),
        },
      ],
      withEvents(notices(2)),
    );
    view.update(ended);
    assert.equal(rows().length, 2);
  });
});

describe('transcript view streaming', () => {
  const delta = (/** @type {string} */ piece) =>
    event('text_delta', { blockId: 'b1', parentToolUseId: null, text: piece });
  const answer = () => one(items(), '.msg-assistant').textContent;

  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  });

  it('draws a burst of deltas at a limited rate and catches up when the timer fires', () => {
    const first = withEvents([delta('a')]);
    view.update(first);
    assert.equal(answer(), 'a');
    const second = withEvents([delta('b')], first);
    view.update(second);
    assert.equal(answer(), 'a');
    const third = withEvents([delta('c')], second);
    view.update(third);
    assert.equal(answer(), 'a');
    mock.timers.tick(STREAMING_RENDER_MS);
    assert.equal(answer(), 'abc');
  });

  it('draws a delta at once when enough time has passed', () => {
    const first = withEvents([delta('a')]);
    view.update(first);
    mock.timers.tick(STREAMING_RENDER_MS + 1);
    view.update(withEvents([delta('b')], first));
    assert.equal(answer(), 'ab');
  });

  it('keeps the elements of the blocks that did not change while a reply grows', () => {
    const first = withEvents([delta('first paragraph\n\nsecond')]);
    view.update(first);
    const answerBody = one(items(), '.md');
    const [head, tail] = answerBody.childNodes;
    mock.timers.tick(STREAMING_RENDER_MS + 1);
    const second = withEvents([delta(' paragraph\n\n```js\nlet x\n```')], first);
    view.update(second);
    assert.equal(one(items(), '.md'), answerBody);
    assert.equal(answerBody.childNodes[0], head);
    assert.notEqual(answerBody.childNodes[1], tail);
    assert.equal(answerBody.childNodes.length, 3);
    assert.equal(answerBody.childNodes[1].textContent, 'second paragraph');
    assert.match(answerBody.childNodes[2].textContent, /let x/);
  });

  it('draws the settled text at once, whatever the rate', () => {
    const first = withEvents([delta('a')]);
    view.update(first);
    const second = withEvents([delta('b')], first);
    view.update(second);
    assert.equal(answer(), 'a');
    view.update(
      withEvents(
        [event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'a1', text: 'final answer' })],
        second,
      ),
    );
    assert.equal(answer(), 'final answer');
  });

  it('redraws a streaming reply in the same element, which loses its mark once settled', () => {
    const first = withEvents([delta('a')]);
    view.update(first);
    const element = one(items(), '.msg-assistant');
    assert.equal(element.className, 'msg msg-assistant streaming');
    mock.timers.tick(STREAMING_RENDER_MS + 1);
    const second = withEvents([delta('b')], first);
    view.update(second);
    assert.equal(one(items(), '.msg-assistant'), element);
    assert.equal(answer(), 'ab');
    view.update(
      withEvents(
        [event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'a1', text: 'ab' })],
        second,
      ),
    );
    assert.equal(one(items(), '.msg-assistant'), element);
    assert.equal(element.className, 'msg msg-assistant');
  });

  it('offers to copy a settled reply as the Markdown Claude wrote', async () => {
    /** @type {string[]} */
    const copied = [];
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async (/** @type {string} */ text) => copied.push(text) } },
    });
    const first = withEvents([delta('**a')]);
    view.update(first);
    assert.deepEqual(all(items(), '.msg-actions'), []);
    const markdown = '**ab**\n\n```js\nx\n```';
    view.update(
      withEvents(
        [event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'a1', text: markdown })],
        first,
      ),
    );
    const button = all(one(items(), '.msg-actions'), 'button').find(
      (candidate) => candidate.getAttribute('aria-label') === 'Copy as Markdown',
    );
    assert.ok(button);
    button.dispatchEvent(/** @type {any} */ ({ type: 'click' }));
    await Promise.resolve();
    assert.deepEqual(copied, [markdown]);
  });

  it('offers a shell block of a reply as a command once its fence closes', () => {
    const first = withEvents([delta('```bash\ngit sta')]);
    view.update(first);
    assert.deepEqual(all(items(), '.code-run'), []);
    const text = '```bash\ngit status\n```';
    view.update(
      withEvents(
        [event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'a1', text })],
        first,
      ),
    );
    one(items(), '.code-run').click();
    assert.deepEqual(calls, ['shell git status']);
  });

  it('forks from a settled answer of the main conversation only', async () => {
    const first = withEvents([delta('a')]);
    view.update(first);
    assert.deepEqual(all(items(), '[aria-label="Fork from here"]'), []);
    view.update(
      withEvents(
        [
          event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'a1', text: 'answer' }),
          event('text', { blockId: 'b2', parentToolUseId: 'tool-1', uuid: 'a2', text: 'inner' }),
        ],
        first,
      ),
    );
    const forks = all(items(), '[aria-label="Fork from here"]');
    assert.equal(forks.length, 1);
    forks[0].dispatchEvent(/** @type {any} */ ({ type: 'click' }));
    await Promise.resolve();
    assert.ok(calls.some((entry) => /^fork \S+ a1$/.test(entry)));
  });

  it('schedules no catch up when nothing is behind', () => {
    const first = withEvents([delta('a')]);
    view.update(first);
    mock.timers.tick(STREAMING_RENDER_MS * 3);
    assert.equal(answer(), 'a');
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
            { type: 'route/changed', route: { view: 'session', id: 's2' } },
          ],
          running,
        ),
        's2',
      ),
      'a past session that finished loading': run(
        [
          { type: 'route/changed', route: { view: 'session', id: 'p9' } },
          { type: 'history/loading', sessionId: 'p9' },
          {
            type: 'history/loaded',
            sessionId: 'p9',
            value: transcriptFromEvents('p9', notices(1), false, '/work'),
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
        { type: 'route/changed', route: { view: 'session', id: 'p9' } },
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
            value: transcriptFromEvents('p9', notices(1), false, '/work'),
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
