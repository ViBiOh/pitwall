import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { event, summary, task } from '../helpers/wire-events.js';
import { all, installDom, one, pause } from './dom.js';
import { run, sessionState } from './state.js';
import { transcriptFromEvents } from '../../../src/web/js/lib/transcript.js';
import {
  calls,
  items,
  refuseSendNow,
  setupTranscriptView,
  view,
  withEvents,
} from './transcript-harness.js';

installDom();
const isColoured = (/** @type {any} */ node) => node.className.startsWith('syn-');

/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */
/** @typedef {import('../../../src/protocol.js').SessionEvent} SessionEvent */

setupTranscriptView();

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

  describe('a message that waits behind the running turn', () => {
    const sent = withEvents([event('user', { uuid: 'u1', text: 'one more thing' })]);
    /** @param {import('../../../src/protocol.js').WaitingMessage[]} waiting */
    const show = (waiting) =>
      view.update(
        run(
          [{ type: 'stream/sessions', sessions: [summary({ status: 'running', waiting })] }],
          sent,
        ),
      );
    const button = () => one(one(items(), '.queued-meta'), 'button');

    it('is marked until the agent reads it', () => {
      show([{ uuid: 'u1', canSendNow: true }]);
      assert.equal(one(items(), '.queued-meta').textContent, 'QueuedSend now');
      show([]);
      assert.equal(all(items(), '.queued-meta').length, 0);
    });

    it('offers no button when the turn cannot give way to it', () => {
      show([{ uuid: 'u1', canSendNow: false }]);
      assert.equal(one(items(), '.queued-meta').textContent, 'Queued');
    });

    it('is sent now once, and again only after a refusal', async () => {
      show([{ uuid: 'u1', canSendNow: true }]);
      refuseSendNow();
      button().click();
      assert.equal(button().disabled, true);
      await pause();
      assert.equal(button().disabled, false);
      assert.deepEqual(calls, ['sendNow s1 u1']);
    });

    it('is not offered again while the agent puts its work aside', async () => {
      show([{ uuid: 'u1', canSendNow: true }]);
      button().click();
      await pause();
      assert.equal(button().disabled, true);
    });
  });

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
            null,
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
