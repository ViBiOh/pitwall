import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  applyEvents,
  applyProgress,
  applyReset,
  emptyTranscript,
  transcriptFromEvents,
} from '../../src/web/js/lib/transcript.js';
import { event, permissionRequest, resetCounter } from './helpers/wire-events.js';
import { textItem, toolItem } from './helpers/items.js';

/**
 * @param {SessionEvent[]} events
 * @param {Transcript} [start]
 */
function run(events, start = emptyTranscript('s1')) {
  return applyEvents(start, events);
}

/**
 * @param {Transcript} transcript
 * @param {SessionEvent} next
 */
function applyEvent(transcript, next) {
  return applyEvents(transcript, [next]);
}

/** @typedef {import('../../src/protocol.js').SessionEvent} SessionEvent */
/** @typedef {import('../../src/web/js/lib/transcript.js').Transcript} Transcript */

const textDelta = (/** @type {string} */ blockId, /** @type {string} */ text, extra = {}) =>
  event('text_delta', { blockId, parentToolUseId: null, text, ...extra });
const text = (/** @type {string} */ blockId, /** @type {string} */ body, uuid = `u-${blockId}`) =>
  event('text', { blockId, parentToolUseId: null, uuid, text: body });
const toolUse = (/** @type {string} */ toolUseId, extra = {}) =>
  event('tool_use', {
    toolUseId,
    parentToolUseId: null,
    uuid: `u-${toolUseId}`,
    name: 'Bash',
    input: { command: 'ls' },
    ...extra,
  });
const toolResult = (/** @type {string} */ toolUseId, extra = {}) =>
  event('tool_result', {
    toolUseId,
    uuid: `r-${toolUseId}`,
    isError: false,
    text: 'ok',
    patch: null,
    backgroundTaskId: null,
    ...extra,
  });
const request = (
  /** @type {Partial<import('../../src/protocol.js').PermissionRequest>} */ extra = {},
) => event('permission_request', permissionRequest(extra));
const resolved = (
  /** @type {string} */ requestId,
  /** @type {'allow'|'deny'|'cancelled'} */ decision = 'allow',
  /** @type {'once'|'session'|null} */ scope = 'once',
) => event('permission_resolved', { requestId, decision, scope });

describe('transcript reducer', () => {
  beforeEach(resetCounter);

  it('starts empty and resets keeping only the trimmed flag', () => {
    const filled = run([text('b1', 'hi')]);
    const reset = applyReset(filled, { sessionId: 's1', logId: 'abc', trimmed: true });
    assert.deepEqual(reset, { ...emptyTranscript('s1'), trimmed: true });
  });

  it('ignores events at or below lastSeq', () => {
    const first = run([text('b1', 'one')]);
    const again = applyEvent(
      first,
      event('text', { blockId: 'b1', parentToolUseId: null, uuid: 'x', text: 'two' }, 1),
    );
    assert.equal(again, first);
    assert.equal(first.lastSeq, 1);
  });

  it('accumulates deltas then replaces them with the final text', () => {
    const streaming = run([textDelta('m:0', 'Hel'), textDelta('m:0', 'lo')]);
    assert.equal(textItem(streaming, 'b:m:0').text, 'Hello');
    assert.equal(textItem(streaming, 'b:m:0').streaming, true);

    const done = applyEvent(streaming, text('m:0', 'Hello!'));
    assert.equal(textItem(done, 'b:m:0').text, 'Hello!');
    assert.equal(textItem(done, 'b:m:0').streaming, false);
    assert.deepEqual(done.order, ['b:m:0']);
  });

  it('creates a text item straight from a final event', () => {
    const next = run([text('b1', 'hi')]);
    assert.deepEqual(next.order, ['b:b1']);
  });

  it('pairs tool_use then result', () => {
    const next = run([
      toolUse('t1'),
      toolResult('t1', { text: 'out', isError: true, backgroundTaskId: 'b1' }),
    ]);
    assert.equal(toolItem(next, 't:t1').name, 'Bash');
    assert.deepEqual(toolItem(next, 't:t1').result, {
      isError: true,
      text: 'out',
      patch: null,
      truncated: false,
      backgroundTaskId: 'b1',
    });
    assert.deepEqual(next.order, ['t:t1']);
  });

  it('pairs result then tool_use through a placeholder', () => {
    const early = run([toolResult('t1', { truncated: true })]);
    assert.equal(toolItem(early, 't:t1').name, 'Tool');
    const late = applyEvent(early, toolUse('t1'));
    assert.equal(toolItem(late, 't:t1').name, 'Bash');
    assert.equal(toolItem(late, 't:t1').result?.truncated, true);
    assert.deepEqual(late.order, ['t:t1']);
  });

  it('shows a permission request for an unseen tool', () => {
    const next = run([request()]);
    assert.deepEqual(next.pending, ['req-1']);
    assert.equal(toolItem(next, 't:tool-1').name, 'Bash');
    assert.equal(toolItem(next, 't:tool-1').requestId, 'req-1');
  });

  it('attaches a request to an existing tool item', () => {
    const next = run([toolUse('tool-1'), request()]);
    assert.deepEqual(next.order, ['t:tool-1']);
    assert.equal(toolItem(next, 't:tool-1').requestId, 'req-1');
  });

  it('keys a request without a tool use id by the request id', () => {
    const next = run([
      request({ requestId: 'req-q', toolUseId: null, kind: 'link', toolName: 'srv' }),
    ]);
    assert.ok(next.items['t:req-q']);
  });

  /** @type {Record<string, ['allow'|'deny'|'cancelled', 'once'|'session'|null]>} */
  const resolutions = {
    allow: ['allow', 'once'],
    'allow for the session': ['allow', 'session'],
    deny: ['deny', null],
    cancelled: ['cancelled', null],
  };
  for (const [name, [decision, scope]] of Object.entries(resolutions)) {
    it(`resolves a request: ${name}`, () => {
      const next = run([toolUse('tool-1'), request(), resolved('req-1', decision, scope)]);
      assert.deepEqual(next.pending, []);
      assert.deepEqual(next.permissions['req-1'].resolution, { decision, scope });
      assert.equal(toolItem(next, 't:tool-1').decision, decision);
      assert.equal(toolItem(next, 't:tool-1').scope, scope);
    });
  }

  it('ignores a resolution for an unknown request', () => {
    const before = run([toolUse('tool-1')]);
    const after = applyEvent(before, resolved('nope'));
    assert.deepEqual(after.items, before.items);
    assert.deepEqual(after.pending, before.pending);
  });

  it('keeps pending requests oldest first', () => {
    const next = run([
      request({ requestId: 'a', toolUseId: 'ta' }),
      request({ requestId: 'b', toolUseId: 'tb' }),
      resolved('a'),
    ]);
    assert.deepEqual(next.pending, ['b']);
  });

  it('retracts items by uuid from the order and from children', () => {
    const next = run([
      toolUse('parent'),
      text('child', 'inner', 'doomed'),
      text('b1', 'outer', 'also-doomed'),
      event('text', { blockId: 'b2', parentToolUseId: null, uuid: 'keep', text: 'kept' }),
    ]);
    const nested = run(
      [event('text', { blockId: 'c', parentToolUseId: 'parent', uuid: 'child-uuid', text: 'x' })],
      next,
    );
    assert.deepEqual(toolItem(nested, 't:parent').children, ['b:c']);
    const retracted = applyEvent(
      nested,
      event('retract', { uuids: ['child-uuid', 'doomed', 'also-doomed'] }),
    );
    assert.deepEqual(retracted.order, ['t:parent', 'b:b2']);
    assert.deepEqual(toolItem(retracted, 't:parent').children, []);
    assert.equal(retracted.items['b:c'], undefined);
  });

  it('nests subagent items under their parent tool', () => {
    const next = run([
      toolUse('agent', { name: 'Agent' }),
      toolUse('inner', { parentToolUseId: 'agent' }),
      toolResult('inner'),
    ]);
    assert.deepEqual(next.order, ['t:agent']);
    assert.deepEqual(toolItem(next, 't:agent').children, ['t:inner']);
    assert.equal(toolItem(next, 't:inner').result?.text, 'ok');
  });

  it('falls back to the top level when the parent is unknown', () => {
    const next = run([toolUse('inner', { parentToolUseId: 'missing' })]);
    assert.deepEqual(next.order, ['t:inner']);
  });

  it('turn_end appends a turn and stops streaming text', () => {
    const next = run([
      textDelta('m:0', 'partial'),
      event('turn_end', {
        ok: true,
        subtype: 'success',
        durationMs: 5,
        costUsd: 0.1,
        numTurns: 1,
        errors: [],
      }),
    ]);
    assert.equal(textItem(next, 'b:m:0').streaming, false);
    assert.equal(next.order.length, 2);
    assert.equal(next.items[next.order[1]].kind, 'turn');
  });

  it('appends notices', () => {
    const next = run([event('notice', { level: 'warn', text: 'careful' })]);
    assert.equal(next.items[next.order[0]].kind, 'notice');
  });

  it('records progress on a tool only', () => {
    const base = run([toolUse('t1')]);
    assert.equal(
      toolItem(applyProgress(base, { toolUseId: 't1', elapsedSeconds: 3 }), 't:t1').progressSeconds,
      3,
    );
    assert.equal(applyProgress(base, { toolUseId: 'zzz', elapsedSeconds: 3 }), base);
  });

  it('keeps identity of untouched items and bumps the rev of changed ones', () => {
    const before = run([text('b1', 'one'), toolUse('t1')]);
    const after = applyEvent(before, toolResult('t1'));
    assert.equal(after.items['b:b1'], before.items['b:b1']);
    assert.notEqual(after.items['t:t1'], before.items['t:t1']);
    assert.equal(toolItem(after, 't:t1').rev, toolItem(before, 't:t1').rev + 1);
  });

  it('shows a ! command as one item that its result completes', () => {
    const shellResult = {
      stdout: 'out',
      stderr: '',
      exitCode: 1,
      signal: null,
      timedOut: false,
      cancelled: false,
      truncated: true,
      durationMs: 40,
    };
    const cases = {
      'command then result': [
        event('shell', { uuid: 'c1', command: 'make' }),
        event('shell_result', { uuid: 'c1', ...shellResult }),
      ],
      'a result alone, as from a history cut before its command': [
        event('shell_result', { uuid: 'c1', ...shellResult }),
      ],
    };
    for (const [name, events] of Object.entries(cases)) {
      const next = run(events);
      assert.deepEqual(next.order, ['s:c1'], name);
      const item = next.items['s:c1'];
      assert.equal(item.kind, 'shell', name);
      assert.deepEqual(item.kind === 'shell' && item.result, shellResult, name);
    }
    const waiting = run([event('shell', { uuid: 'c2', command: 'ls' })]);
    const item = waiting.items['s:c2'];
    assert.deepEqual(item.kind === 'shell' && [item.command, item.result], ['ls', null]);
  });

  it('keeps a command in its place among messages', () => {
    const next = run([
      event('user', { uuid: 'u1', text: 'hi' }),
      event('shell', { uuid: 'c1', command: 'ls' }),
      event('user', { uuid: 'u2', text: 'then' }),
      event('shell', { uuid: 'c1', command: 'ls' }),
    ]);
    assert.deepEqual(next.order, ['u:u1', 's:c1', 'u:u2']);
  });

  it('builds a transcript from history events', () => {
    const events = [
      event('user', { uuid: 'u1', text: 'hi' }, 1),
      event('text', { blockId: 'b', parentToolUseId: null, uuid: 'a1', text: 'hello' }, 2),
    ];
    const next = transcriptFromEvents('h1', events, true, '/work/app', null);
    assert.equal(next.trimmed, true);
    assert.equal(next.cwd, '/work/app');
    assert.deepEqual(next.order, ['u:u1', 'b:b']);
    assert.equal(next.lastSeq, 2);
  });

  describe('user messages with images', () => {
    const png = { mediaType: 'image/png', bytes: 1200 };

    /** @type {Record<string, [Record<string, unknown>, unknown[]]>} */
    const cases = {
      'keeps the image metadata': [{ uuid: 'u1', text: 'look', images: [png] }, [png]],
      'an image only message': [{ uuid: 'u1', text: '', images: [png, png] }, [png, png]],
      'a text only message has no images': [{ uuid: 'u1', text: 'hi' }, []],
    };
    for (const [name, [fields, want]] of Object.entries(cases)) {
      it(name, () => {
        const next = run([event('user', fields)]);
        const item = next.items['u:u1'];
        assert.equal(item.kind, 'user');
        assert.deepEqual(item.kind === 'user' && item.images, want);
      });
    }

    it('does not duplicate a replayed message', () => {
      const user = event('user', { uuid: 'u1', text: 'look', images: [png] }, 1);
      const once = run([user]);
      assert.equal(run([user], once), once);
    });
  });

  it('ignores unknown event types', () => {
    const before = run([text('b1', 'x')]);
    const after = applyEvent(before, event('mystery', {}));
    assert.deepEqual(after.items, before.items);
  });

  it('gives the same result for one batch as for one event at a time', () => {
    const events = [
      toolUse('t1'),
      textDelta('m:0', 'He'),
      textDelta('m:0', 'llo'),
      toolResult('t1'),
      request({ requestId: 'r9', toolUseId: 't9' }),
      text('m:0', 'Hello!'),
    ];
    const stepwise = events.reduce(applyEvent, emptyTranscript('s1'));
    const batched = run(events);
    assert.deepEqual(batched.order, stepwise.order);
    assert.deepEqual(batched.pending, stepwise.pending);
    assert.deepEqual(batched.lastSeq, stepwise.lastSeq);
    assert.equal(textItem(batched, 'b:m:0').text, textItem(stepwise, 'b:m:0').text);
  });

  it('keeps the truncated flag of a permission request', () => {
    const next = run([event('permission_request', { ...permissionRequest(), truncated: true })]);
    assert.equal(next.permissions['req-1'].truncated, true);
  });

  describe('work per event', () => {
    /**
     * @param {Transcript} before
     * @param {Transcript} after
     * @returns {string[]} keys of the items that were rewritten
     */
    const rewritten = (before, after) =>
      Object.keys(after.items).filter((key) => after.items[key] !== before.items[key]);

    /** @param {number} count */
    const withMessages = (count) =>
      run(Array.from({ length: count }, (_slot, index) => textDelta(`m:${index}`, 'x')));

    for (const size of [10, 2000]) {
      it(`rewrites one item per event in a transcript of ${size} items`, () => {
        const start = withMessages(size);
        const next = applyEvent(start, textDelta('m:3', 'y'));
        assert.deepEqual(rewritten(start, next), ['b:m:3']);
      });
    }

    it('applies a batch of 5000 events as one patch each and touches nothing else', () => {
      const start = withMessages(1000);
      const touched = 50;
      const rounds = 100;
      const batch = Array.from({ length: touched * rounds }, (_slot, index) =>
        textDelta(`m:${index % touched}`, 'x'),
      );
      const next = run(batch, start);
      assert.equal(rewritten(start, next).length, touched);
      for (let index = 0; index < touched; index++) {
        assert.equal(next.items[`b:m:${index}`].rev, start.items[`b:m:${index}`].rev + rounds);
      }
      assert.equal(next.order.length, start.order.length);
    });
  });
});
