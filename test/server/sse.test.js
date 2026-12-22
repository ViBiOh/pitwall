import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import { createSseWriter, formatSse } from '../../src/server/sse.js';
import { settle } from '../helpers/wait.js';

function fakeResponse() {
  const res = Object.assign(new EventEmitter(), {
    written: /** @type {string[]} */ ([]),
    headers: /** @type {object | null} */ (null),
    ended: false,
    destroyed: false,
    writableLength: 0,
    accepts: true,
    writeHead(/** @type {number} */ status, /** @type {object} */ headers) {
      res.headers = { status, ...headers };
    },
    flushHeaders() {},
    write(/** @type {string} */ chunk) {
      res.written.push(chunk);
      return res.accepts;
    },
    end() {
      res.ended = true;
    },
    destroy() {
      res.destroyed = true;
      res.emit('close');
    },
  });
  return res;
}

/** @param {ReturnType<typeof fakeResponse>} res */
const asResponse = (res) =>
  /** @type {import('node:http').ServerResponse} */ (/** @type {unknown} */ (res));

/** @param {object} frame */
const asFrame = (frame) =>
  /** @type {import('../../src/protocol.js').StreamFrame} */ (/** @type {unknown} */ (frame));

test('formatSse produces single line data and optional ids', () => {
  assert.equal(
    formatSse(asFrame({ id: 'a-1', event: 'event', data: { text: 'line1\nline2\r\n' } })),
    'id: a-1\nevent: event\ndata: {"text":"line1\\nline2\\r\\n"}\n\n',
  );
  assert.equal(
    formatSse(asFrame({ event: 'hello', data: { a: 1 } })),
    'event: hello\ndata: {"a":1}\n\n',
  );
});

test('formatSse data never contains a raw line break', () => {
  const frame = formatSse(asFrame({ event: 'e', data: { text: 'a\nb\rc d' } }));
  assert.equal(frame.split('\n').length, 4);
  assert.equal(frame.includes('\r'), false);
});

test('the writer sends SSE headers immediately', () => {
  const res = fakeResponse();
  createSseWriter(asResponse(res)).end();
  assert.deepEqual(res.headers, {
    status: 200,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
});

test('the writer pings on the heartbeat interval until it ends', (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setInterval'] });
  const res = fakeResponse();
  const writer = createSseWriter(asResponse(res), { heartbeatMs: 15_000 });
  mock.timers.tick(14_999);
  assert.deepEqual(res.written, []);
  mock.timers.tick(1);
  mock.timers.tick(15_000);
  assert.deepEqual(res.written, [': ping\n\n', ': ping\n\n']);
  writer.end();
  mock.timers.tick(60_000);
  assert.equal(res.written.length, 2);
  assert.equal(res.ended, true);
});

test('the heartbeat stops when the response closes', (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setInterval'] });
  const res = fakeResponse();
  createSseWriter(asResponse(res));
  res.emit('close');
  mock.timers.tick(60_000);
  assert.deepEqual(res.written, []);
});

test('exceeding the buffer limit destroys the response', () => {
  const res = fakeResponse();
  const writer = createSseWriter(asResponse(res), { maxBuffered: 100 });
  writer.send(asFrame({ event: 'a', data: 1 }));
  assert.equal(res.destroyed, false);
  res.writableLength = 101;
  writer.send(asFrame({ event: 'a', data: 2 }));
  assert.equal(res.destroyed, true);
  const writes = res.written.length;
  writer.send(asFrame({ event: 'a', data: 3 }));
  assert.equal(res.written.length, writes);
});

test('writeAndDrain waits for the socket and gives up on a client that never drains', async (t) => {
  const drainTimeoutMs = 1_000;
  const cases = {
    'a socket that takes the chunk at once': {
      accepts: true,
      act() {},
      result: true,
      destroyed: false,
    },
    'a drain event': {
      accepts: false,
      act: (/** @type {ReturnType<typeof fakeResponse>} */ res) => res.emit('drain'),
      result: true,
      destroyed: false,
    },
    'a close before the drain': {
      accepts: false,
      act: (/** @type {ReturnType<typeof fakeResponse>} */ res) => res.destroy(),
      result: false,
      destroyed: true,
    },
    'no drain within the timeout': {
      accepts: false,
      act: () => mock.timers.tick(drainTimeoutMs),
      result: false,
      destroyed: true,
    },
    'a drain just before the timeout': {
      accepts: false,
      act(/** @type {ReturnType<typeof fakeResponse>} */ res) {
        mock.timers.tick(drainTimeoutMs - 1);
        res.emit('drain');
        mock.timers.tick(drainTimeoutMs);
      },
      result: true,
      destroyed: false,
    },
  };
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  for (const [name, { accepts, act, result, destroyed }] of Object.entries(cases)) {
    const res = fakeResponse();
    res.accepts = accepts;
    const writer = createSseWriter(asResponse(res), { drainTimeoutMs });
    const pending = writer.writeAndDrain('chunk');
    act(res);
    assert.equal(await pending, result, name);
    assert.equal(res.destroyed, destroyed, name);
    assert.deepEqual(res.written, ['chunk'], name);
    writer.end();
  }
});

test('writeAndDrain writes nothing to a destroyed response', async () => {
  const res = fakeResponse();
  const writer = createSseWriter(asResponse(res));
  res.destroy();
  assert.equal(await writer.writeAndDrain('chunk'), false);
  assert.deepEqual(res.written, []);
});

test('a write while a large chunk drains does not destroy the response', async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  const res = fakeResponse();
  res.accepts = false;
  const writer = createSseWriter(asResponse(res), { maxBuffered: 100, drainTimeoutMs: 1_000 });
  const pending = writer.writeAndDrain('large');
  res.writableLength = 500;
  writer.write(': ping\n\n');
  assert.equal(res.destroyed, false);
  res.writableLength = 0;
  res.emit('drain');
  assert.equal(await pending, true);
  res.writableLength = 500;
  writer.write(': ping\n\n');
  assert.equal(res.destroyed, true);
});

test('replay frames go out before the live ones, in order, one drain at a time', async () => {
  const res = fakeResponse();
  res.accepts = false;
  const writer = createSseWriter(asResponse(res));
  writer.replay([asFrame({ event: 'a', data: 1 }), asFrame({ event: 'a', data: 2 })]);
  writer.enqueue(asFrame({ event: 'b', data: 3 }));
  assert.equal(res.written.length, 1);
  for (const expected of [2, 3]) {
    res.emit('drain');
    await settle();
    assert.equal(res.written.length, expected);
  }
  assert.deepEqual(
    res.written.map((chunk) => chunk.split('\n')[0]),
    ['event: a', 'event: a', 'event: b'],
  );
  assert.equal(res.destroyed, false);
  writer.end();
});

test('live frames past the limit call onOverflow, and a lone large frame and the one in flight are let through', () => {
  /** @type {string[]} */
  const calls = [];
  const res = fakeResponse();
  res.accepts = false;
  const writer = createSseWriter(asResponse(res), {
    maxBuffered: 50,
    onOverflow: () => calls.push('overflow'),
  });
  const frame = asFrame({ event: 'a', data: 'x'.repeat(100) });
  writer.enqueue(frame);
  assert.deepEqual(calls, []);
  writer.enqueue(frame);
  assert.deepEqual(calls, []);
  writer.enqueue(frame);
  assert.deepEqual(calls, ['overflow']);
  writer.destroy();
});
