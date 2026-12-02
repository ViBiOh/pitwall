import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { EXPIRED, IDLE, flowKey, nextFlow } from '../../src/web/js/lib/mcp-flow.js';

/** @typedef {import('../../src/web/js/lib/mcp-flow.js').Flow} Flow */
/** @typedef {import('../../src/web/js/lib/mcp-flow.js').FlowEvent} FlowEvent */

/** @type {Flow} */
const waiting = {
  phase: 'waiting',
  authUrl: 'https://auth.example/start',
  paste: true,
  openedOnHost: false,
  expiresAt: 1000,
  error: null,
  submitting: false,
};

/** @type {FlowEvent} */
const started = {
  type: 'started',
  result: {
    status: 'pending',
    servers: [],
    authUrl: 'https://auth.example/start',
    paste: true,
    openedOnHost: false,
    expiresAt: 1000,
  },
};

describe('nextFlow', () => {
  /** @type {Map<string, {from: Flow, event: FlowEvent, want: Flow}>} */
  const cases = new Map([
    ['starts', { from: IDLE, event: { type: 'start' }, want: { phase: 'starting' } }],
    [
      'start twice is the same start',
      { from: { phase: 'starting' }, event: { type: 'start' }, want: { phase: 'starting' } },
    ],
    [
      'a pending answer waits for the user',
      { from: { phase: 'starting' }, event: started, want: waiting },
    ],
    [
      'a page the host opened is remembered',
      {
        from: { phase: 'starting' },
        event: { ...started, result: { ...started.result, openedOnHost: true } },
        want: { ...waiting, openedOnHost: true },
      },
    ],
    [
      'an authorized answer is done at once',
      {
        from: { phase: 'starting' },
        event: { type: 'started', result: { status: 'authorized', servers: [] } },
        want: { phase: 'done' },
      },
    ],
    [
      'a refused start fails',
      {
        from: { phase: 'starting' },
        event: { type: 'startFailed', message: 'no' },
        want: { phase: 'failed', message: 'no' },
      },
    ],
    [
      'submit locks the form and clears the error',
      {
        from: { ...waiting, error: 'bad' },
        event: { type: 'submit' },
        want: { ...waiting, error: null, submitting: true },
      },
    ],
    [
      'submit while submitting changes nothing',
      {
        from: { ...waiting, submitting: true },
        event: { type: 'submit' },
        want: { ...waiting, submitting: true },
      },
    ],
    [
      'submit outside a wait changes nothing',
      { from: IDLE, event: { type: 'submit' }, want: IDLE },
    ],
    [
      'a submitted address finishes',
      {
        from: { ...waiting, submitting: true },
        event: { type: 'submitted' },
        want: { phase: 'done' },
      },
    ],
    [
      'a rejected address stays open with the reason',
      {
        from: { ...waiting, submitting: true },
        event: { type: 'submitFailed', code: 'invalid_callback', message: 'Wrong address' },
        want: { ...waiting, error: 'Wrong address', submitting: false },
      },
    ],
    [
      'a flow that is over fails for good',
      {
        from: { ...waiting, submitting: true },
        event: { type: 'submitFailed', code: 'no_auth_flow', message: 'Start again' },
        want: { phase: 'failed', message: 'Start again' },
      },
    ],
    [
      'auth_failed fails for good',
      {
        from: waiting,
        event: { type: 'submitFailed', code: 'auth_failed', message: 'Denied' },
        want: { phase: 'failed', message: 'Denied' },
      },
    ],
    [
      'a failure outside a wait is ignored',
      { from: IDLE, event: { type: 'submitFailed', code: 'x', message: 'm' }, want: IDLE },
    ],
    ['not expired yet', { from: waiting, event: { type: 'expire', now: 999 }, want: waiting }],
    [
      'expired',
      {
        from: waiting,
        event: { type: 'expire', now: 1000 },
        want: { phase: 'failed', message: EXPIRED },
      },
    ],
    [
      'expiry does not touch other phases',
      { from: { phase: 'done' }, event: { type: 'expire', now: 5000 }, want: { phase: 'done' } },
    ],
    [
      'cleared returns to idle',
      { from: { phase: 'done' }, event: { type: 'cleared' }, want: IDLE },
    ],
    ['cancel returns to idle', { from: waiting, event: { type: 'cancel' }, want: IDLE }],
  ]);
  for (const [name, { from, event, want }] of cases) {
    it(name, () => assert.deepEqual(nextFlow(from, event), want));
  }

  it('keeps the same object when nothing changes, so a screen can skip drawing', () => {
    assert.equal(nextFlow(IDLE, { type: 'cleared' }), IDLE);
    assert.equal(nextFlow(waiting, { type: 'expire', now: 1 }), waiting);
  });
});

describe('flowKey', () => {
  it('differs whenever the screen differs', () => {
    const keys = [
      IDLE,
      { phase: 'starting' },
      { phase: 'done' },
      { phase: 'failed', message: 'a' },
      { phase: 'failed', message: 'b' },
      waiting,
      { ...waiting, paste: false },
      { ...waiting, openedOnHost: true },
      { ...waiting, error: 'bad' },
      { ...waiting, submitting: true },
      { ...waiting, authUrl: 'https://other.example' },
    ].map((flow) => flowKey(/** @type {Flow} */ (flow)));
    assert.equal(new Set(keys).size, keys.length);
  });

  it('ignores what the screen does not show', () => {
    assert.equal(flowKey(waiting), flowKey({ ...waiting, expiresAt: 5 }));
  });
});
