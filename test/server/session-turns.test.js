import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionTurns } from '../../src/server/session-turns.js';

/**
 * @typedef {ReturnType<typeof createSessionTurns>} Turns
 * @typedef {{steps: (turns: Turns) => void, active: boolean, busy: boolean, busyWithRequest: boolean}} Case
 */

/** @type {Record<string, Case>} */
const STATES = {
  'a new session': { steps: () => {}, active: false, busy: false, busyWithRequest: true },
  'a delivered message': {
    steps: (turns) => turns.deliver('a'),
    active: true,
    busy: true,
    busyWithRequest: true,
  },
  'a result with nothing queued': {
    steps: (turns) => {
      turns.deliver('a');
      turns.endTurn({ queuedTurnCount: 0, ok: true });
    },
    active: false,
    busy: false,
    busyWithRequest: true,
  },
  'a result without a queue count': {
    steps: (turns) => {
      turns.deliver('a');
      turns.endTurn({ ok: true });
    },
    active: false,
    busy: false,
    busyWithRequest: true,
  },
  'a result with a turn queued': {
    steps: (turns) => {
      turns.deliver('a');
      turns.endTurn({ queuedTurnCount: 1, ok: true });
    },
    active: true,
    busy: true,
    busyWithRequest: true,
  },
  'a started turn': {
    steps: (turns) => turns.markWorking(),
    active: true,
    busy: true,
    busyWithRequest: true,
  },
  'an idle report': {
    steps: (turns) => {
      turns.deliver('a');
      turns.reportState('idle');
    },
    active: false,
    busy: true,
    busyWithRequest: true,
  },
  'a running report': {
    steps: (turns) => {
      turns.deliver('a');
      turns.reportState('running');
    },
    active: true,
    busy: true,
    busyWithRequest: true,
  },
};

test('the turn is active and Claude Code busy as each report leaves them', () => {
  for (const [name, { steps, active, busy, busyWithRequest }] of Object.entries(STATES)) {
    const turns = createSessionTurns();
    steps(turns);
    assert.equal(turns.active, active, `${name}: active`);
    assert.equal(turns.isBusy(0), busy, `${name}: busy`);
    assert.equal(turns.isBusy(1), busyWithRequest, `${name}: busy with a request`);
  }
});

test('an idle report keeps the sends that no turn has started, a running one drops them', () => {
  const cases = { idle: true, running: false };
  for (const [state, stillAwaiting] of Object.entries(cases)) {
    const turns = createSessionTurns();
    turns.deliver('a');
    turns.reportState(state);
    assert.equal(turns.cancelAwaiting(['a'], false), stillAwaiting, state);
  }
});

test('reportState says whether Claude Code is idle', () => {
  const turns = createSessionTurns();
  assert.equal(turns.reportState('idle'), true);
  assert.equal(turns.reportState('running'), false);
  assert.equal(turns.reportState('requires_action'), false);
});

test('markWorking reports a change only when the session was not active', () => {
  const turns = createSessionTurns();
  assert.equal(turns.markWorking(), true);
  assert.equal(turns.markWorking(), false);
});

test('only an unsuccessful result after an interrupt request is interrupted', () => {
  /** @type {Record<string, {steps: (turns: Turns) => void, ok: boolean, interrupted: boolean}>} */
  const cases = {
    'no request': { steps: () => {}, ok: false, interrupted: false },
    'a request and a failed result': {
      steps: (turns) => turns.requestInterrupt(),
      ok: false,
      interrupted: true,
    },
    'a request and a successful result': {
      steps: (turns) => turns.requestInterrupt(),
      ok: true,
      interrupted: false,
    },
    'a refused request': {
      steps: (turns) => {
        turns.requestInterrupt();
        turns.interruptRefused();
      },
      ok: false,
      interrupted: false,
    },
    'a request cleared by an idle report': {
      steps: (turns) => {
        turns.requestInterrupt();
        turns.reportState('idle');
      },
      ok: false,
      interrupted: false,
    },
  };
  for (const [name, { steps, ok, interrupted }] of Object.entries(cases)) {
    const turns = createSessionTurns();
    steps(turns);
    turns.endTurn({ queuedTurnCount: 0, ok });
    assert.equal(turns.takeInterrupted(), interrupted, name);
    assert.equal(turns.takeInterrupted(), false, `${name}: asked once`);
  }
});

test('a request that no result used is spent by the next result', () => {
  const turns = createSessionTurns();
  turns.requestInterrupt();
  turns.endTurn({ queuedTurnCount: 0, ok: true });
  turns.endTurn({ queuedTurnCount: 0, ok: false });
  assert.equal(turns.takeInterrupted(), false);
});

test('cancelling sends leaves Claude Code idle only when nothing else is going on', () => {
  /** @type {Record<string, {steps: (turns: Turns) => void, cancelled: string[], halted: boolean, idle: boolean}>} */
  const cases = {
    'every send cancelled': {
      steps: (turns) => turns.deliver('a'),
      cancelled: ['a'],
      halted: false,
      idle: true,
    },
    'a send left': {
      steps: (turns) => {
        turns.deliver('a');
        turns.deliver('b');
      },
      cancelled: ['a'],
      halted: false,
      idle: false,
    },
    'nothing was awaited': {
      steps: (turns) => turns.markWorking(),
      cancelled: [],
      halted: false,
      idle: false,
    },
    'a turn Claude Code reported': {
      steps: (turns) => {
        turns.deliver('a');
        turns.markWorking();
      },
      cancelled: ['a'],
      halted: false,
      idle: false,
    },
    'a session that is closing or failed': {
      steps: (turns) => turns.deliver('a'),
      cancelled: ['a'],
      halted: true,
      idle: false,
    },
    'a message that was never delivered': {
      steps: (turns) => turns.deliver('a'),
      cancelled: ['other'],
      halted: false,
      idle: false,
    },
  };
  for (const [name, { steps, cancelled, halted, idle }] of Object.entries(cases)) {
    const turns = createSessionTurns();
    steps(turns);
    assert.equal(turns.cancelAwaiting(cancelled, halted), idle, name);
    if (idle) {
      assert.equal(turns.active, false, name);
      assert.equal(turns.isBusy(0), false, name);
    }
  }
});

test('a settled cancel clears the interrupt request', () => {
  const turns = createSessionTurns();
  turns.deliver('a');
  turns.requestInterrupt();
  assert.equal(turns.cancelAwaiting(['a'], false), true);
  turns.endTurn({ queuedTurnCount: 0, ok: false });
  assert.equal(turns.takeInterrupted(), false);
});
