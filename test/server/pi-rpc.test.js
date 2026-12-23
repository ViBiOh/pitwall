import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { PI_EXIT_GRACE_MS } from '../../src/server/constants.js';
import { createPiRpc } from '../../src/server/pi-rpc.js';
import { settle, waitFor } from '../helpers/wait.js';

/** @param {{claim?: (record: Record<string, unknown>) => boolean}} [options] */
function setup({ claim } = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  /** @type {string[]} */
  const kills = [];
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    /** @param {string} signal */
    kill: (signal) => kills.push(signal) > 0,
  });
  /** @type {string[]} */
  const noise = [];
  /** @type {any[]} */
  const written = [];
  stdin.setEncoding('utf8');
  stdin.on('data', (/** @type {string} */ chunk) =>
    written.push(
      ...chunk
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ),
  );
  const rpc = createPiRpc({
    child: /** @type {any} */ (child),
    onStderr: (line) => noise.push(line),
    claim,
  });
  /** @type {any[]} */
  const events = [];
  /** @type {{done: boolean, error: unknown}} */
  const ended = { done: false, error: null };
  void (async () => {
    try {
      for await (const record of rpc.events) {
        events.push(record);
      }
    } catch (err) {
      ended.error = err;
    }
    ended.done = true;
  })();
  /** @param {number | null} code @param {string | null} [signal] */
  const close = (code, signal = null) => {
    stdout.end();
    child.emit('close', code, signal);
  };
  return { rpc, child, stdout, stderr, kills, noise, written, events, ended, close };
}

test('records split on LF only, whatever the chunks, and a CR before it is dropped', async () => {
  const { stdout, events, noise } = setup();
  const text = 'one\u2028two\u2029three';
  const line = JSON.stringify({ type: 'message_update', text });
  stdout.write(line.slice(0, 10));
  stdout.write(`${line.slice(10)}\r\n{"type":"agent_`);
  stdout.write('settled"}\n\nnot json\n');
  await waitFor(() => events.length === 2 && noise.length === 1, 'records');
  assert.deepEqual(events, [{ type: 'message_update', text }, { type: 'agent_settled' }]);
  assert.deepEqual(noise, ['not json']);
});

test('responses settle the request of their id, in any order', async () => {
  const { rpc, stdout, written, events } = setup();
  const first = rpc.request({ type: 'get_state' });
  const second = rpc.request({ type: 'set_model', provider: 'openai', modelId: 'gpt-5' });
  await waitFor(() => written.length === 2, 'commands');
  assert.deepEqual(written, [
    { type: 'get_state', id: '1' },
    { type: 'set_model', provider: 'openai', modelId: 'gpt-5', id: '2' },
  ]);
  stdout.write(
    `${JSON.stringify({ id: '2', type: 'response', command: 'set_model', success: false, error: 'Model not found' })}\n`,
  );
  stdout.write(
    `${JSON.stringify({ id: '1', type: 'response', command: 'get_state', success: true, data: { thinkingLevel: 'off' } })}\n`,
  );
  await assert.rejects(second, { message: 'Model not found' });
  assert.deepEqual(await first, { thinkingLevel: 'off' });
  assert.deepEqual(events, []);
});

test('stderr lines go to the callback, blank ones left out', async () => {
  const { stderr, noise } = setup();
  stderr.write('warming up\n\n  \nready');
  stderr.write('\n');
  await waitFor(() => noise.length === 2, 'stderr lines');
  assert.deepEqual(noise, ['warming up', 'ready']);
});

test('how pi exits ends the events and the pending requests', async () => {
  /** @type {Record<string, {code: number | null, signal?: string | null, closed: boolean, error: string | null}>} */
  const cases = {
    'a clean exit': { code: 0, closed: false, error: null },
    'a failure': { code: 3, closed: false, error: 'pi exited with code 3' },
    'a signal': { code: null, signal: 'SIGKILL', closed: false, error: 'pi exited with SIGKILL' },
    'an exit after close': { code: 1, closed: true, error: null },
  };
  for (const [name, { code, signal, closed, error }] of Object.entries(cases)) {
    const { rpc, ended, close } = setup();
    const pending = rpc.request({ type: 'abort' });
    if (closed) {
      rpc.close();
    }
    close(code, signal);
    await assert.rejects(pending, { message: 'pi exited' }, name);
    await waitFor(() => ended.done, name);
    assert.equal(
      ended.error === null ? null : /** @type {Error} */ (ended.error).message,
      error,
      name,
    );
    await assert.rejects(
      rpc.request({ type: 'get_state' }),
      { message: 'pi is not running' },
      name,
    );
  }
});

test('a spawn failure fails the events with its error', async () => {
  const { child, ended } = setup();
  child.emit('error', Object.assign(new Error('spawn pi ENOENT'), { code: 'ENOENT' }));
  await waitFor(() => ended.done, 'the end');
  assert.equal(/** @type {Error} */ (ended.error).message, 'spawn pi ENOENT');
});

test('close ends stdin, then terminates and kills a pi that is still running after each grace', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { rpc, child, kills, close } = setup();
  let ended = false;
  child.stdin.on('finish', () => {
    ended = true;
  });
  rpc.close();
  rpc.close();
  await settle();
  assert.equal(ended, true);
  t.mock.timers.tick(PI_EXIT_GRACE_MS);
  assert.deepEqual(kills, ['SIGTERM']);
  t.mock.timers.tick(PI_EXIT_GRACE_MS);
  assert.deepEqual(kills, ['SIGTERM', 'SIGKILL']);

  const terminated = setup();
  terminated.rpc.close();
  t.mock.timers.tick(PI_EXIT_GRACE_MS);
  terminated.close(0);
  await settle();
  t.mock.timers.tick(PI_EXIT_GRACE_MS);
  assert.deepEqual(terminated.kills, ['SIGTERM']);

  const other = setup();
  other.rpc.close();
  other.close(0);
  await settle();
  t.mock.timers.tick(PI_EXIT_GRACE_MS);
  assert.deepEqual(other.kills, []);
  close(0);
});

test('a claimed event leaves the events, and is seen before the response that follows it', async () => {
  /** @type {string[]} */
  const seen = [];
  const { rpc, stdout, events } = setup({
    claim: (record) => {
      seen.push(String(record.message));
      return record.message === 'mine';
    },
  });
  const answered = rpc.request({ type: 'prompt', message: '/mcp' }).then(() => seen.length);
  stdout.write(
    [
      { type: 'extension_ui_request', method: 'notify', message: 'mine' },
      { type: 'extension_ui_request', method: 'notify', message: 'other' },
      { id: '1', type: 'response', command: 'prompt', success: true, data: {} },
    ]
      .map((record) => `${JSON.stringify(record)}\n`)
      .join(''),
  );
  assert.equal(await answered, 2);
  await waitFor(() => events.length === 1, 'the event');
  assert.deepEqual(
    events.map((record) => record.message),
    ['other'],
  );
});
