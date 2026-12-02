import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { all, installDom, one } from './dom.js';
import { run, sessionState } from './state.js';

installDom();
const { createPlanStrip } = await import('../../../src/web/js/ui/plan-strip.js');

/** @typedef {import('../../../src/protocol.js').PlanItem} PlanItem */

/**
 * @param {string} itemId
 * @param {PlanItem['status']} status
 * @param {Partial<PlanItem>} [extra]
 * @returns {PlanItem}
 */
const item = (itemId, status, extra = {}) => ({
  id: itemId,
  content: `Do ${itemId}`,
  activeForm: `Doing ${itemId}`,
  status,
  ...extra,
});

const SEVEN = [
  item('1', 'completed'),
  item('2', 'completed'),
  item('3', 'completed'),
  item('4', 'in_progress'),
  item('5', 'pending'),
  item('6', 'pending'),
  item('7', 'pending'),
];

/** @type {ReturnType<typeof createPlanStrip>} */
let strip;

/**
 * @param {PlanItem[]} items
 * @param {import('../../../src/web/js/lib/store.js').Action[]} [extra]
 */
const stateWith = (items, extra = []) =>
  run([{ type: 'stream/plan', sessionId: 's1', items }, ...extra], sessionState());

const toggle = () => one(strip.el, '.plan-toggle');
const list = () => one(strip.el, '.plan-list');
const announcer = () => one(strip.el, '[role="status"]');

beforeEach(() => {
  installDom();
  strip = createPlanStrip();
});

describe('plan strip', () => {
  it('is hidden without a plan', () => {
    strip.update(sessionState());
    assert.equal(strip.el.hidden, true);
  });

  it('is hidden on the home view', () => {
    strip.update(stateWith(SEVEN));
    strip.update(stateWith(SEVEN, [{ type: 'route/changed', route: { view: 'home' } }]));
    assert.equal(strip.el.hidden, true);
  });

  it('is hidden again once the plan is emptied', () => {
    strip.update(stateWith(SEVEN));
    strip.update(stateWith([]));
    assert.equal(strip.el.hidden, true);
  });

  it('shows progress, a spoken form of it and the step in progress as the headline', () => {
    strip.update(stateWith(SEVEN));
    assert.equal(one(strip.el, '.plan-progress').textContent, '3/7');
    assert.match(toggle().textContent, /3\/7 plan steps done/);
    assert.equal(one(strip.el, '.plan-headline').textContent, 'Doing 4');
  });

  it('is a labelled region with a toggle that says what it controls and its state', () => {
    strip.update(stateWith(SEVEN));
    assert.equal(strip.el.getAttribute('aria-label'), 'Plan');
    assert.equal(toggle().getAttribute('aria-controls'), list().getAttribute('id'));
    assert.equal(toggle().getAttribute('aria-expanded'), 'false');
    assert.equal(list().hidden, true);
  });

  it('expands to a real list of every step with its status in text', () => {
    strip.update(stateWith(SEVEN));
    toggle().click();
    assert.equal(toggle().getAttribute('aria-expanded'), 'true');
    assert.equal(list().hidden, false);
    assert.equal(list().tagName, 'UL');
    const rows = all(list(), 'li');
    assert.equal(rows.length, 7);
    assert.match(rows[0].textContent, /^☑Completed: Do 1$/);
    assert.match(rows[3].textContent, /^◐In progress: Doing 4$/);
    assert.match(rows[4].textContent, /^☐Pending: Do 5$/);
    assert.ok(rows[0].classList.contains('todo-completed'));
    assert.equal(one(rows[0], '.todo-mark').getAttribute('aria-hidden'), 'true');
  });

  it('collapses again and remembers the choice for each session', () => {
    const base = run(
      [{ type: 'stream/plan', sessionId: 's2', items: [item('x', 'pending')] }],
      stateWith(SEVEN),
    );
    strip.update(base);
    toggle().click();
    assert.equal(list().hidden, false);
    strip.update(run([{ type: 'route/changed', route: { view: 'session', id: 's2' } }], base));
    assert.equal(list().hidden, true);
    strip.update(base);
    assert.equal(list().hidden, false);
    toggle().click();
    assert.equal(list().hidden, true);
  });

  it('keeps its rows across updates that change nothing for them', () => {
    strip.update(stateWith(SEVEN));
    toggle().click();
    const before = all(list(), 'li');
    strip.update(stateWith(SEVEN.map((entry) => ({ ...entry }))));
    assert.deepEqual(all(list(), 'li'), before);
  });

  it('names the next step when nothing is in progress', () => {
    strip.update(stateWith([item('1', 'completed'), item('2', 'pending')]));
    assert.equal(one(strip.el, '.plan-headline').textContent, 'Next: Do 2');
  });

  it('shows hidden characters in step text spelled out', () => {
    strip.update(stateWith([item('1', 'in_progress', { activeForm: 'Run‮ls' })]));
    assert.match(one(strip.el, '.plan-headline').textContent, /⟨U\+202E⟩/);
  });
});

describe('plan strip announcements', () => {
  it('says nothing on the first sight of a plan', () => {
    strip.update(stateWith(SEVEN));
    assert.equal(announcer().textContent, '');
  });

  it('announces the step that completed', () => {
    strip.update(stateWith(SEVEN));
    strip.update(
      stateWith([
        ...SEVEN.slice(0, 3),
        item('4', 'completed'),
        item('5', 'in_progress'),
        ...SEVEN.slice(5),
      ]),
    );
    assert.equal(announcer().textContent, 'Completed: Do 4');
  });

  it('says nothing for a step that only starts', () => {
    strip.update(stateWith(SEVEN));
    strip.update(
      stateWith(
        SEVEN.map((entry) => (entry.id === '5' ? { ...entry, status: 'in_progress' } : entry)),
      ),
    );
    assert.equal(announcer().textContent, '');
  });

  it('does not repeat an announcement when the same plan arrives again', () => {
    strip.update(stateWith(SEVEN));
    const done = SEVEN.map((entry) =>
      entry.id === '4' ? { ...entry, status: /** @type {const} */ ('completed') } : entry,
    );
    strip.update(stateWith(done));
    announcer().textContent = '';
    strip.update(stateWith(done));
    assert.equal(announcer().textContent, '');
  });

  it('does not announce what another session completed when switching', () => {
    strip.update(stateWith(SEVEN));
    const other = run(
      [
        { type: 'stream/plan', sessionId: 's2', items: [item('a', 'completed')] },
        { type: 'route/changed', route: { view: 'session', id: 's2' } },
      ],
      stateWith(SEVEN),
    );
    strip.update(other);
    assert.equal(announcer().textContent, '');
  });
});
