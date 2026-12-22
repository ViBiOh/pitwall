import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  BACKOFF_MS,
  HELLO_TIMEOUT_MS,
  STALL_HEARTBEATS,
  STREAM_STABLE_MS,
} from '../../src/web/js/constants.js';
import { openStream } from '../../src/web/js/net/stream.js';
import { settle } from '../helpers/wait.js';
import { asFetch, controlledStream, createFakeTimers } from './helpers/fake-net.js';

/** @typedef {ReturnType<typeof controlledStream>} Handle */
/** @typedef {(init: RequestInit) => Promise<Response>} Step */
/** @typedef {import('../../src/web/js/lib/sse-parser.js').SseFrame} SseFrame */

const isStall = (/** @type {number} */ millis) => millis >= HELLO_TIMEOUT_MS;
const isStable = (/** @type {number} */ millis) => millis === STREAM_STABLE_MS;
const isRetry = (/** @type {number} */ millis) => !isStall(millis) && !isStable(millis);

/**
 * @param {Step[]} script
 * @param {Partial<Parameters<typeof openStream>[0]>} [options]
 */
function setup(script, options = {}) {
  /** @type {{url: string, headers: Record<string, string>}[]} */
  const calls = [];
  const fake = createFakeTimers();
  /** @type {SseFrame[]} */
  const frames = [];
  /** @type {string[]} */
  const states = [];
  /** @type {unknown[]} */
  const errors = [];
  const fetchStub = asFetch(async (url, init) => {
    calls.push({ url, headers: /** @type {Record<string, string>} */ (init.headers) });
    const step = script[Math.min(calls.length - 1, script.length - 1)];
    return step(init);
  });
  const stream = openStream({
    fetch: fetchStub,
    getToken: () => 'tok',
    sessionId: 's1',
    onFrame: (frame) => frames.push(frame),
    onState: (state) => states.push(state),
    onError: (error) => errors.push(error),
    timers: fake.timers,
    ...options,
  });
  return { stream, calls, fake, frames, states, errors };
}

/** @type {Step} */
const fail = () => Promise.reject(new TypeError('network down'));
const status = (/** @type {number} */ code) => () =>
  Promise.resolve(new Response('', { status: code }));
const opened = (/** @type {Handle[]} */ sink) => (/** @type {RequestInit} */ init) => {
  const handle = controlledStream(init.signal ?? undefined);
  sink.push(handle);
  return Promise.resolve(new Response(handle.body, { status: 200 }));
};

describe('openStream', () => {
  it('sends the token, accept header and session', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, calls } = setup([opened(sink)]);
    await settle();
    assert.equal(calls[0].url, '/api/stream?session=s1');
    assert.equal(calls[0].headers.Authorization, 'Bearer tok');
    assert.equal(calls[0].headers.Accept, 'text/event-stream');
    assert.equal(calls[0].headers['Last-Event-ID'], undefined);
    stream.close();
  });

  it('streams without a session when none is given', async () => {
    const { stream, calls } = setup([fail], { sessionId: null });
    await settle();
    assert.equal(calls[0].url, '/api/stream');
    stream.close();
  });

  /** @type {Record<string, [Partial<Parameters<typeof openStream>[0]>, string]>} */
  const urls = {
    'asks for the trace of a session': [{ trace: true }, '/api/stream?session=s1&trace=1'],
    'leaves the trace off by default': [{ trace: false }, '/api/stream?session=s1'],
    'never asks for a trace without a session': [{ sessionId: null, trace: true }, '/api/stream'],
    'encodes the session id': [
      { sessionId: 'a/b', trace: true },
      '/api/stream?session=a%2Fb&trace=1',
    ],
  };
  for (const [name, [options, want]] of Object.entries(urls)) {
    it(name, async () => {
      const { stream, calls } = setup([fail], options);
      await settle();
      assert.equal(calls[0].url, want);
      stream.close();
    });
  }

  it('sends the initial Last-Event-ID', async () => {
    const { stream, calls } = setup([fail], { lastEventId: 'abc-7' });
    await settle();
    assert.equal(calls[0].headers['Last-Event-ID'], 'abc-7');
    stream.close();
  });

  it('delivers frames and reports state', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, frames, states } = setup([opened(sink)]);
    await settle();
    sink[0].push('event: hello\ndata: {"a":1}\n\n');
    await settle();
    assert.deepEqual(states, ['connecting', 'open']);
    assert.deepEqual(frames, [{ event: 'hello', data: '{"a":1}', id: '' }]);
    stream.close();
  });

  it('resends the last event id after a reconnect', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, calls, fake } = setup([opened(sink), opened(sink)]);
    await settle();
    sink[0].push('id: log-4\nevent: event\ndata: {}\n\n');
    sink[0].end();
    await settle();
    fake.fire(isRetry);
    await settle();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].headers['Last-Event-ID'], 'log-4');
    stream.close();
  });

  it('ignores ids carried by non event frames', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, calls, fake } = setup([opened(sink), opened(sink)], { lastEventId: 'old-1' });
    await settle();
    sink[0].push('event: sessions\ndata: {}\n\n');
    sink[0].end();
    await settle();
    fake.fire(isRetry);
    await settle();
    assert.equal(calls[1].headers['Last-Event-ID'], 'old-1');
    stream.close();
  });

  it('backs off 0.5, 1, 2, 4, 8, 15 then stays at 15 seconds', async () => {
    const { stream, fake, states } = setup([fail]);
    const delays = [];
    for (let attempt = 0; attempt < BACKOFF_MS.length + 2; attempt++) {
      await settle();
      delays.push(fake.fire(isRetry));
    }
    assert.deepEqual(delays, [500, 1000, 2000, 4000, 8000, 15000, 15000, 15000]);
    assert.equal(states[0], 'connecting');
    assert.ok(states.slice(1).every((state) => state === 'reconnecting'));
    stream.close();
  });

  it('applies up to 20 percent of jitter', async () => {
    const fake = createFakeTimers();
    for (const [random, want] of [
      [0, 400],
      [1, 600],
    ]) {
      const timers = { ...fake.timers, random: () => random };
      const stream = openStream({
        fetch: asFetch(() => Promise.reject(new TypeError('network down'))),
        getToken: () => 't',
        sessionId: null,
        onFrame() {},
        onState() {},
        onError() {},
        timers,
      });
      await settle();
      assert.equal(fake.fire(isRetry), want);
      stream.close();
    }
  });

  it('resets the backoff after an event arrives', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, fake } = setup([fail, fail, opened(sink), opened(sink), fail]);
    await settle();
    assert.equal(fake.fire(isRetry), 500);
    await settle();
    assert.equal(fake.fire(isRetry), 1000);
    await settle();
    sink[0].end();
    await settle();
    assert.equal(fake.fire(isRetry), 2000);
    await settle();
    sink[1].push('id: 1\nevent: event\ndata: {}\n\n');
    await settle();
    sink[1].end();
    await settle();
    assert.equal(fake.fire(isRetry), 500);
    stream.close();
  });

  it('keeps backing off when the server only sends hello before dropping', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, fake } = setup([opened(sink)]);
    const delays = [];
    for (let round = 0; round < 3; round++) {
      await settle();
      sink[round].push('event: hello\ndata: {}\n\n');
      await settle();
      sink[round].end();
      await settle();
      delays.push(fake.fire(isRetry));
    }
    assert.deepEqual(delays, [500, 1000, 2000]);
    stream.close();
  });

  it('resets the backoff after a connection that stayed open', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, fake } = setup([fail, opened(sink), fail]);
    await settle();
    assert.equal(fake.fire(isRetry), 500);
    await settle();
    sink[0].push('event: hello\ndata: {}\n\n');
    await settle();
    fake.fire(isStable);
    sink[0].end();
    await settle();
    assert.equal(fake.fire(isRetry), 500);
    stream.close();
  });

  it('retries on server errors', async () => {
    const { stream, fake } = setup([status(502)]);
    await settle();
    assert.equal(fake.fire(isRetry), 500);
    stream.close();
  });

  it('stops on 401 and reports unauthorized', async () => {
    const { stream, fake, states } = setup([status(401)]);
    await settle();
    assert.deepEqual(states, ['connecting', 'unauthorized']);
    assert.equal(fake.pending().length, 0);
    stream.close();
  });

  /** @param {string} code */
  const tooMany = (code) => () =>
    Promise.resolve(
      new Response(JSON.stringify({ error: { code, message: 'no' } }), { status: 429 }),
    );

  it('stops on 429 too_many_streams and reports refused', async () => {
    const { stream, fake, states, calls } = setup([tooMany('too_many_streams')]);
    await settle();
    assert.deepEqual(states, ['connecting', 'refused']);
    assert.equal(fake.pending().length, 0);
    assert.equal(calls.length, 1);
    stream.close();
  });

  it('retries a 429 that is not about streams', async () => {
    const { stream, fake, states } = setup([tooMany('rate_limited')]);
    await settle();
    assert.deepEqual(states, ['connecting', 'reconnecting']);
    assert.equal(fake.pending(isRetry).length, 1);
    stream.close();
  });

  it('retries a 429 without a readable body', async () => {
    const { stream, states } = setup([status(429)]);
    await settle();
    assert.deepEqual(states, ['connecting', 'reconnecting']);
    stream.close();
  });

  it('reconnects when the stream stalls', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, calls, fake } = setup([opened(sink), opened(sink)]);
    await settle();
    assert.equal(fake.pending(isStall).length, 1);
    fake.fire(isStall);
    await settle();
    assert.equal(fake.pending(isRetry).length, 1);
    fake.fire(isRetry);
    await settle();
    assert.equal(calls.length, 2);
    stream.close();
  });

  it('re-arms the stall timer on every chunk', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, fake } = setup([opened(sink)]);
    await settle();
    const [[first]] = fake.pending(isStall);
    sink[0].push(': ping\n\n');
    await settle();
    const [[second]] = fake.pending(isStall);
    assert.notEqual(first, second);
    assert.equal(fake.pending(isStall).length, 1);
    stream.close();
  });

  it('close stops everything', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, calls, fake, states } = setup([opened(sink)]);
    await settle();
    stream.close();
    await settle();
    assert.equal(fake.pending().length, 0);
    assert.equal(calls.length, 1);
    assert.equal(states.includes('reconnecting'), false);
  });

  it('close cancels a pending retry', async () => {
    const { stream, fake, calls } = setup([fail]);
    await settle();
    assert.equal(fake.pending(isRetry).length, 1);
    stream.close();
    assert.equal(fake.pending(isRetry).length, 0);
    assert.equal(calls.length, 1);
  });

  it('derives the stall timeout from the hello heartbeat', async () => {
    /** @type {Handle[]} */
    const sink = [];
    const { stream, fake } = setup([opened(sink)]);
    await settle();
    sink[0].push('event: hello\ndata: {"heartbeatMs":20000}\n\n');
    await settle();
    const [[, timer]] = fake.pending(isStall);
    assert.equal(timer.millis, STALL_HEARTBEATS * 20000);
    stream.close();
  });

  it('reports a frame handler failure and keeps reading', async () => {
    /** @type {Handle[]} */
    const sink = [];
    /** @type {SseFrame[]} */
    const seen = [];
    const { stream, errors } = setup([opened(sink)], {
      onFrame(frame) {
        seen.push(frame);
        if (frame.event === 'boom') {
          throw new Error('bad frame');
        }
      },
    });
    await settle();
    sink[0].push('event: boom\ndata: {}\n\nevent: after\ndata: {}\n\n');
    await settle();
    assert.equal(errors.length, 1);
    assert.deepEqual(
      seen.map((frame) => frame.event),
      ['boom', 'after'],
    );
    stream.close();
  });

  it('aborts the previous request and cancels its reader before reconnecting', async () => {
    /** @type {Handle[]} */
    const sink = [];
    /** @type {AbortSignal[]} */
    const signals = [];
    const step = (/** @type {RequestInit} */ init) => {
      signals.push(/** @type {AbortSignal} */ (init.signal));
      return opened(sink)(init);
    };
    const { stream, fake } = setup([step, step]);
    await settle();
    fake.fire(isStall);
    await settle();
    assert.equal(signals[0].aborted, true);
    fake.fire(isRetry);
    await settle();
    assert.equal(signals.length, 2);
    assert.equal(signals[1].aborted, false);
    stream.close();
  });
});
