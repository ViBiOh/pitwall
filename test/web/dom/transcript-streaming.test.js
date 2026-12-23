import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

import { event, summary } from '../helpers/wire-events.js';
import { all, installDom, one } from './dom.js';
import { TWO_HARNESSES, run, sessionState } from './state.js';
import { calls, items, setupTranscriptView, view, withEvents } from './transcript-harness.js';

installDom();
const { STREAMING_RENDER_MS } = await import('../../../src/web/js/constants.js');

/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */

setupTranscriptView();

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

  it('offers no fork when the harness of the session keeps no history', () => {
    const piSession = run(
      [
        { type: 'info/refreshed', info: TWO_HARNESSES },
        { type: 'stream/sessions', sessions: [summary({ harness: 'pi' })] },
      ],
      sessionState(),
    );
    view.update(
      withEvents(
        [event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'a1', text: 'answer' })],
        piSession,
      ),
    );
    assert.equal(answer(), 'answer');
    assert.deepEqual(all(items(), '[aria-label="Fork from here"]'), []);
  });

  it('schedules no catch up when nothing is behind', () => {
    const first = withEvents([delta('a')]);
    view.update(first);
    mock.timers.tick(STREAMING_RENDER_MS * 3);
    assert.equal(answer(), 'a');
  });
});
