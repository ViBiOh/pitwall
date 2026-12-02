import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampStrings, EventLog } from '../../src/server/event-log.js';

const makeLog = (options = {}) =>
  new EventLog({ maxEvents: 100, maxBytes: 1_000_000, now: () => 42, ...options });

test('append assigns monotonic seq and the clock time', () => {
  const log = makeLog();
  const seqs = [1, 2, 3].map(() => log.append({ type: 'notice', level: 'info', text: 'x' }));
  assert.deepEqual(
    seqs.map((event) => event.seq),
    [1, 2, 3],
  );
  assert.equal(seqs[0].ts, 42);
  assert.equal(log.lastSeq, 3);
  assert.match(log.logId, /^[0-9a-f]{16}$/);
});

test('append keeps a ts supplied by the caller and ignores a supplied seq', () => {
  const log = makeLog();
  const event = log.append({ type: 'notice', seq: 99, ts: 0, level: 'info', text: 'x' });
  assert.equal(event.seq, 1);
  assert.equal(event.ts, 0);
});

test('the count bound evicts from the head and records evictedThrough', () => {
  const log = makeLog({ maxEvents: 3 });
  for (let i = 0; i < 5; i += 1) {
    log.append({ type: 'notice', level: 'info', text: String(i) });
  }
  assert.deepEqual(
    log.all().map((event) => event.seq),
    [3, 4, 5],
  );
  assert.equal(log.evictedThrough, 2);
});

test('the byte bound evicts from the head', () => {
  const log = makeLog({ maxBytes: 300 });
  for (let i = 0; i < 10; i += 1) {
    log.append({ type: 'notice', level: 'info', text: 'x'.repeat(50) });
  }
  assert.ok(log.all().length < 10);
  assert.ok(log.evictedThrough > 0);
  assert.equal(log.all().at(-1)?.seq, 10);
});

test('a final text drops its deltas without counting as eviction', () => {
  const log = makeLog();
  log.append({ type: 'text_delta', blockId: 'b:0', parentToolUseId: null, text: 'he' });
  log.append({ type: 'text_delta', blockId: 'other', parentToolUseId: null, text: 'keep' });
  log.append({ type: 'text_delta', blockId: 'b:0', parentToolUseId: null, text: 'llo' });
  log.append({ type: 'text', blockId: 'b:0', uuid: 'u', parentToolUseId: null, text: 'hello' });
  assert.deepEqual(
    log.all().map((event) => [event.seq, event.type]),
    [
      [2, 'text_delta'],
      [4, 'text'],
    ],
  );
  assert.equal(log.evictedThrough, 0);
});

test('since across a compacted range still yields the final text', () => {
  const log = makeLog();
  log.append({ type: 'text_delta', blockId: 'b', parentToolUseId: null, text: 'a' });
  log.append({ type: 'text', blockId: 'b', uuid: 'u', parentToolUseId: null, text: 'a' });
  assert.deepEqual(
    log.since(1).map((event) => event.type),
    ['text'],
  );
  assert.deepEqual(log.since(2), []);
});

test('compaction frees the bytes of the dropped deltas', () => {
  const log = makeLog({ maxBytes: 2_000 });
  for (let round = 0; round < 20; round += 1) {
    log.append({
      type: 'text_delta',
      blockId: `b${round}`,
      parentToolUseId: null,
      text: 'x'.repeat(100),
    });
    log.append({ type: 'text', blockId: `b${round}`, uuid: 'u', parentToolUseId: null, text: 'y' });
  }
  assert.equal(log.evictedThrough, 0);
});

test('long strings at any depth are clamped and marked truncated', () => {
  const log = makeLog();
  const event = log.append({
    type: 'tool_use',
    input: { nested: [{ blob: 'z'.repeat(200_000) }], short: 'ok' },
  });
  const { input } = /** @type {{input: {nested: {blob: string}[], short: string}}} */ (
    /** @type {unknown} */ (event)
  );
  assert.equal(event.truncated, true);
  assert.ok(input.nested[0].blob.length <= 131_072);
  assert.match(input.nested[0].blob, /\[truncated \d+ characters\]$/);
  assert.equal(input.short, 'ok');
});

test('clampStrings is idempotent and leaves short values alone', () => {
  const once = clampStrings({ text: 'q'.repeat(300_000), n: 1, flag: true, none: null });
  const twice = clampStrings(once.value);
  assert.equal(twice.truncated, false);
  assert.deepEqual(twice.value, once.value);
  assert.equal(clampStrings({ a: 'b' }).truncated, false);
});

test('clampStrings keeps __proto__ as plain data', () => {
  const parsed = JSON.parse('{"__proto__": {"polluted": true}}');
  const { value } = clampStrings(parsed);
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
});

test('subscribers receive events until they unsubscribe', () => {
  const log = makeLog();
  /** @type {number[]} */
  const seen = [];
  const unsubscribe = log.subscribe((event) => seen.push(event.seq));
  log.append({ type: 'notice', level: 'info', text: 'a' });
  unsubscribe();
  log.append({ type: 'notice', level: 'info', text: 'b' });
  assert.deepEqual(seen, [1]);
});

test('a pending permission request is never evicted, and a resolved one is', () => {
  const log = makeLog({ maxEvents: 3 });
  log.append({ type: 'permission_request', requestId: 'r1' });
  for (let i = 0; i < 6; i += 1) {
    log.append({ type: 'notice', level: 'info', text: String(i) });
  }
  assert.equal(log.all()[0].type, 'permission_request');
  assert.equal(log.all().length, 3);

  log.append({ type: 'permission_resolved', requestId: 'r1' });
  log.append({ type: 'notice', level: 'info', text: 'more' });
  assert.equal(
    log.all().some((event) => event.type === 'permission_request'),
    false,
  );
});

const NOTICE = { type: 'notice', level: 'info', text: 'note' };
/** @param {string} blockId @param {string} [text] */
const delta = (blockId, text = 'd') => ({
  type: 'text_delta',
  blockId,
  parentToolUseId: null,
  text,
});
/** @param {string} blockId */
const finalText = (blockId) => ({
  type: 'text',
  blockId,
  uuid: 'u',
  parentToolUseId: null,
  text: 'done',
});
/** @param {EventLog} log */
const seqsOf = (log) => log.all().map((event) => event.seq);
/** @param {EventLog} log */
const typesOf = (log) => log.all().map((event) => event.type);

test('deltas do not count against the event bound, the next counted event evicts the head', () => {
  const log = makeLog({ maxEvents: 3 });
  for (let i = 0; i < 3; i += 1) {
    log.append(NOTICE);
  }
  for (let i = 0; i < 20; i += 1) {
    log.append(delta('b'));
  }
  assert.equal(log.all().length, 23);
  assert.equal(log.evictedThrough, 0);

  log.append(NOTICE);
  assert.equal(log.evictedThrough, 1);
  assert.equal(log.all().length, 23);
  assert.equal(log.all()[0].seq, 2);
});

test('one long answer never pushes the history out', () => {
  const log = makeLog({ maxEvents: 5 });
  for (let i = 0; i < 5; i += 1) {
    log.append({ ...NOTICE, text: `note ${i}` });
  }
  for (let i = 0; i < 500; i += 1) {
    log.append(delta('long', 'word '));
  }
  assert.deepEqual(seqsOf(log).slice(0, 5), [1, 2, 3, 4, 5]);
  assert.equal(log.evictedThrough, 0);

  log.append(finalText('long'));
  assert.deepEqual(typesOf(log), ['notice', 'notice', 'notice', 'notice', 'text']);
  assert.equal(log.evictedThrough, 1);
});

test('deltas count against the byte bound and leave the head first', () => {
  const log = makeLog({ maxBytes: 1_000 });
  log.append(NOTICE);
  log.append(NOTICE);
  for (let i = 0; i < 20; i += 1) {
    log.append(delta('b', 'x'.repeat(100)));
  }
  assert.ok(log.evictedThrough >= 2);
  assert.ok(log.all().length < 22);
  assert.equal(
    log.all().every((event) => event.type === 'text_delta'),
    true,
  );
  assert.equal(log.all().at(-1)?.seq, 22);
});

test('a final text whose deltas were all evicted is kept on its own', () => {
  const log = makeLog({ maxBytes: 600 });
  for (let i = 0; i < 20; i += 1) {
    log.append(delta('b', 'x'.repeat(100)));
  }
  log.append(finalText('b'));
  assert.deepEqual(typesOf(log), ['text']);
});

test('the end of a turn drops the deltas that never got a final text', () => {
  const cases = {
    'orphans of several blocks': {
      steps: [delta('b1'), delta('b2'), delta('b1'), NOTICE, { type: 'turn_end' }],
      expected: ['notice', 'turn_end'],
    },
    'a finished block and an orphan': {
      steps: [delta('b1'), delta('b2'), finalText('b1'), { type: 'turn_end' }],
      expected: ['text', 'turn_end'],
    },
    'a turn without deltas': {
      steps: [NOTICE, { type: 'turn_end' }],
      expected: ['notice', 'turn_end'],
    },
    'deltas after the turn ended stay': {
      steps: [delta('b1'), { type: 'turn_end' }, delta('b2')],
      expected: ['turn_end', 'text_delta'],
    },
  };
  for (const [name, { steps, expected }] of Object.entries(cases)) {
    const log = makeLog();
    for (const step of steps) {
      log.append(step);
    }
    assert.deepEqual(typesOf(log), expected, name);
    assert.equal(log.evictedThrough, 0, name);
  }
});

test('the bytes of dropped orphan deltas are given back', () => {
  const log = makeLog({ maxBytes: 2_000 });
  for (let round = 0; round < 20; round += 1) {
    log.append(delta(`b${round}`, 'x'.repeat(100)));
    log.append({ type: 'turn_end' });
  }
  assert.equal(log.evictedThrough, 0);
  assert.equal(log.all().length, 20);
});

test('open permission requests stay while everything else is evicted in order', () => {
  const cases = {
    'one open request': { requests: ['r1'], maxEvents: 3, kept: [1, 6, 7], evictedThrough: 5 },
    'two open requests': {
      requests: ['r1', 'r2'],
      maxEvents: 3,
      kept: [1, 2, 7],
      evictedThrough: 6,
    },
    'requests beyond the bound': {
      requests: ['r1', 'r2'],
      maxEvents: 1,
      kept: [1, 2],
      evictedThrough: 7,
    },
  };
  for (const [name, { requests, maxEvents, kept, evictedThrough }] of Object.entries(cases)) {
    const log = makeLog({ maxEvents });
    for (const requestId of requests) {
      log.append({ type: 'permission_request', requestId });
    }
    for (let i = requests.length; i < 7; i += 1) {
      log.append(NOTICE);
    }
    assert.deepEqual(seqsOf(log), kept, name);
    assert.equal(log.evictedThrough, evictedThrough, name);
  }
});

test('a resolved request is evicted like any event from the head', () => {
  const log = makeLog({ maxEvents: 3 });
  log.append({ type: 'permission_request', requestId: 'r1' });
  for (let i = 0; i < 5; i += 1) {
    log.append(NOTICE);
  }
  assert.deepEqual(seqsOf(log), [1, 5, 6]);

  log.append({ type: 'permission_resolved', requestId: 'r1' });
  assert.deepEqual(seqsOf(log), [5, 6, 7]);
  assert.equal(log.evictedThrough, 4);
});

test('eviction stays correct across thousands of events and the compaction of the head', () => {
  const log = makeLog({ maxEvents: 10 });
  const total = 3_000;
  for (let i = 0; i < total; i += 1) {
    log.append(NOTICE);
  }
  assert.deepEqual(
    seqsOf(log),
    Array.from({ length: 10 }, (hole, index) => total - 9 + index),
  );
  assert.equal(log.evictedThrough, total - 10);
  assert.deepEqual(
    log.since(total - 2).map((event) => event.seq),
    [total - 1, total],
  );

  log.append(delta('b'));
  log.append(finalText('b'));
  assert.deepEqual(typesOf(log).slice(-2), ['notice', 'text']);
  assert.equal(
    log.all().some((event) => event.type === 'text_delta'),
    false,
  );
});

test('an open request keeps its place while thousands of events pass it', () => {
  const log = makeLog({ maxEvents: 10 });
  log.append({ type: 'permission_request', requestId: 'r1' });
  for (let i = 0; i < 2_500; i += 1) {
    log.append(NOTICE);
  }
  assert.equal(log.all().length, 10);
  assert.equal(log.all()[0].type, 'permission_request');
  assert.equal(log.all().at(-1)?.seq, 2_501);
  assert.equal(log.evictedThrough, 2_492);
});
