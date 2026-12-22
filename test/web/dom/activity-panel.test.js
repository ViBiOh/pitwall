import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, fakeEvent, installDom, one } from './dom.js';
import { run, sessionState } from './state.js';

installDom();
const { createActivityPanel } = await import('../../../src/web/js/ui/activity-panel.js');
const { TRACE_RENDER_MAX } = await import('../../../src/web/js/constants.js');

/** @typedef {import('../../../src/protocol.js').TraceEntry} TraceEntry */
/** @typedef {import('../../../src/protocol.js').TraceKind} TraceKind */

/** @type {number} */
let closed;
/** @type {ReturnType<typeof createActivityPanel>} */
let panel;

/**
 * @param {number} seq
 * @param {TraceKind} kind
 * @param {string} title
 * @param {string|null} [detail]
 * @returns {TraceEntry}
 */
const entry = (seq, kind, title, detail = null) => ({ seq, ts: 1000 * seq, kind, title, detail });

/**
 * @param {TraceEntry[]} entries
 * @param {boolean} [open]
 */
const stateWith = (entries, open = true) =>
  run(
    [
      { type: 'stream/trace', sessionId: 's1', entries },
      { type: 'ui/open', name: 'activity', open },
    ],
    sessionState(),
  );

const lines = () => all(panel.el, '.trace-row');
const chip = (/** @type {string} */ kind) => one(panel.el, `.kind-chip.trace-${kind}`);
const count = () => one(panel.el, '.activity-count').textContent;
const search = () => one(panel.el, 'input');

/** @param {string} value */
function type(value) {
  search().value = value;
  search().dispatchEvent(fakeEvent('input'));
}

beforeEach(() => {
  installDom();
  closed = 0;
  panel = createActivityPanel({ onClose: () => (closed += 1) });
});

describe('activity panel visibility', () => {
  it('is hidden until opened and reports whether it is on screen', () => {
    assert.equal(panel.update(stateWith([entry(1, 'sdk', 'a')], false)), false);
    assert.equal(panel.el.hidden, true);
    assert.equal(panel.update(stateWith([entry(1, 'sdk', 'a')])), true);
    assert.equal(panel.el.hidden, false);
  });

  it('is hidden on a view without a live session', () => {
    const home = run([{ type: 'route/changed', value: { view: 'home' } }], stateWith([]));
    assert.equal(panel.update(home), false);
  });

  it('is a labelled complementary region with a labelled scroll area', () => {
    assert.equal(panel.el.tagName, 'ASIDE');
    assert.equal(panel.el.getAttribute('aria-label'), 'Activity');
    assert.equal(one(panel.el, '.activity-scroll').getAttribute('aria-label'), 'Activity log');
  });

  it('closes from its button', () => {
    one(panel.el, '.icon-button').click();
    assert.equal(closed, 1);
  });
});

describe('activity panel lines', () => {
  const entries = [
    entry(1, 'sdk', 'init', 'model x'),
    entry(2, 'tool', 'Bash ls'),
    entry(3, 'tool', 'Read file'),
    entry(4, 'error', 'boom', 'stack'),
  ];

  it('lists every line with its clock time, kind, title and detail', () => {
    panel.update(stateWith(entries));
    assert.equal(lines().length, 4);
    assert.match(lines()[0].textContent, /init/);
    assert.match(lines()[0].textContent, /model x/);
    assert.ok(lines()[3].classList.contains('trace-error'));
    assert.equal(count(), '4 lines');
  });

  it('counts one line in the singular', () => {
    panel.update(stateWith([entry(1, 'sdk', 'a')]));
    assert.equal(count(), '1 line');
  });

  it('counts each kind on its chip', () => {
    panel.update(stateWith(entries));
    assert.match(chip('tool').textContent, /2/);
    assert.match(chip('sdk').textContent, /1/);
    assert.match(chip('hook').textContent, /0/);
  });

  it('filters by kind with toggle buttons that say whether they are pressed', () => {
    panel.update(stateWith(entries));
    assert.equal(chip('tool').getAttribute('aria-pressed'), 'false');
    chip('tool').click();
    assert.equal(chip('tool').getAttribute('aria-pressed'), 'true');
    assert.equal(lines().length, 2);
    assert.equal(count(), '2 lines');
    chip('tool').click();
    assert.equal(lines().length, 4);
  });

  it('filters by text in the kind, title and detail', () => {
    panel.update(stateWith(entries));
    type('stack');
    assert.equal(lines().length, 1);
    type('nothing matches this');
    assert.equal(lines().length, 0);
    assert.equal(one(panel.el, '.activity-empty').textContent, 'No line matches the filter');
  });

  it('waits for activity when there is none', () => {
    panel.update(stateWith([]));
    assert.equal(one(panel.el, '.activity-empty').textContent, 'Waiting for activity…');
    assert.equal(one(panel.el, '.activity-empty').hidden, false);
  });

  it('draws only the latest lines of a long log and says so', () => {
    const many = Array.from({ length: TRACE_RENDER_MAX + 20 }, (_slot, index) =>
      entry(index + 1, 'sdk', `line ${index}`),
    );
    panel.update(stateWith(many));
    assert.equal(lines().length, TRACE_RENDER_MAX);
    assert.equal(count(), `last ${TRACE_RENDER_MAX} of ${TRACE_RENDER_MAX + 20}`);
    assert.match(lines()[0].textContent, /line 20/);
  });

  it('shows hidden characters in a title spelled out', () => {
    panel.update(stateWith([entry(1, 'tool', 'rm‮gpj')]));
    assert.match(one(lines()[0], '.trace-title').textContent, /⟨U\+202E⟩/);
  });

  it('names each copy button for the line it copies', () => {
    panel.update(stateWith(entries));
    const names = lines().map((row) => one(row, '.icon-button').getAttribute('aria-label'));
    assert.deepEqual(names, [
      'Copy line: init',
      'Copy line: Bash ls',
      'Copy line: Read file',
      'Copy line: boom',
    ]);
  });
});

describe('activity panel updates', () => {
  const entries = [entry(1, 'sdk', 'a'), entry(2, 'tool', 'b')];

  it('leaves every node alone when the state is the same', () => {
    const state = stateWith(entries);
    panel.update(state);
    const before = lines();
    const chips = all(panel.el, '.kind-count');
    panel.update({ ...state });
    assert.deepEqual(lines(), before);
    assert.deepEqual(all(panel.el, '.kind-count'), chips);
  });

  it('keeps the rows it has and adds the new ones', () => {
    const state = stateWith(entries);
    panel.update(state);
    const before = lines();
    panel.update(
      run([{ type: 'stream/trace', sessionId: 's1', entries: [entry(3, 'hook', 'c')] }], state),
    );
    assert.equal(lines().length, 3);
    assert.deepEqual(lines().slice(0, 2), before);
    assert.match(chip('hook').textContent, /1/);
  });

  it('does not recount the chips while the reader types a filter', () => {
    panel.update(stateWith(entries));
    const chips = all(panel.el, '.kind-count');
    type('a');
    assert.deepEqual(all(panel.el, '.kind-count'), chips);
  });

  it('redraws when the filter text changes with the same entries', () => {
    panel.update(stateWith(entries));
    type('b');
    assert.equal(lines().length, 1);
    type('');
    assert.equal(lines().length, 2);
  });

  it('follows the log to the bottom, and offers a way back after the reader scrolls up', () => {
    const scroll = one(panel.el, '.activity-scroll');
    panel.update(stateWith(entries));
    assert.equal(one(panel.el, '.new-pill').hidden, true);
    scroll.scrollTop = 0;
    Object.defineProperty(scroll, 'scrollHeight', {
      get: () => lines().length * 1000,
      configurable: true,
    });
    scroll.dispatchEvent(fakeEvent('scroll'));
    panel.update(
      run(
        [{ type: 'stream/trace', sessionId: 's1', entries: [entry(3, 'sdk', 'c')] }],
        stateWith(entries),
      ),
    );
    assert.equal(one(panel.el, '.new-pill').hidden, false);
    one(panel.el, '.new-pill').click();
    assert.equal(one(panel.el, '.new-pill').hidden, true);
    assert.equal(scroll.scrollTop, 3000);
  });
});
