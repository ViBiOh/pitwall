import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_QUEUED_BYTES, MAX_QUEUED_MESSAGES } from '../../src/server/constants.js';
import { isDomainError } from '../helpers/errors.js';
import { eventsOf, findEvent } from '../helpers/session-events.js';
import {
  assistantText,
  assistantToolUse,
  backgroundTasks,
  lifecycle,
  result,
  sessionState,
  system,
} from '../helpers/sdk-fixtures.js';
import { startSession } from '../helpers/session.js';
import { settle } from '../helpers/wait.js';

/** @typedef {import('../../src/server/session.js').LiveSession} LiveSession */

/** @param {LiveSession} session */
const summaryOf = (session) => session.summary();

/** @param {LiveSession} session */
const turnEnds = (session) => eventsOf(session).filter((event) => event.type === 'turn_end');

test('status follows the lifecycle table', async () => {
  const { session, query } = await startSession();
  assert.equal(summaryOf(session).status, 'idle');

  session.send('go');
  assert.equal(summaryOf(session).status, 'running');

  const asking = query.ask('Bash', { command: 'ls' }, { title: 'Run ls' });
  assert.equal(summaryOf(session).status, 'awaiting');
  assert.equal(summaryOf(session).pending, 1);
  assert.equal(summaryOf(session).attention, 'Bash');

  const requestId = findEvent(session, 'permission_request').requestId;
  session.broker.decide(requestId, { decision: 'allow', scope: 'once' });
  await asking;
  assert.equal(summaryOf(session).status, 'running');
  assert.equal(summaryOf(session).attention, null);

  query.emit(result({ costUsd: 0.25 }));
  await settle();
  const done = summaryOf(session);
  assert.equal(done.status, 'idle');
  assert.equal(done.turns, 1);
  assert.equal(done.costUsd, 0.25);
  assert.equal(eventsOf(session).at(-1)?.type, 'turn_end');
});

test('queued turns keep the session running and session_state_changed overrides', async () => {
  const { session, query } = await startSession({ prompt: 'a' });
  query.emit(result({ queued: 1 }));
  await settle();
  assert.equal(summaryOf(session).status, 'running');
  query.emit(system({ subtype: 'session_state_changed', state: 'idle' }));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');
  query.emit(system({ subtype: 'session_state_changed', state: 'requires_action' }));
  await settle();
  assert.equal(summaryOf(session).status, 'running');
});

test('main thread output marks a turn Claude Code started without a state change', async () => {
  const { session, query } = await startSession({ prompt: 'a' });
  session.send('queued while the turn ends');
  query.emit(result({ queued: 0 }));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');

  query.emit(assistantText({ messageId: 'sub', parent: 'tool-1', text: 'subagent' }));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');

  query.emit(assistantToolUse({ messageId: 'main', toolUseId: 'tool-2', name: 'Bash', input: {} }));
  await settle();
  assert.equal(summaryOf(session).status, 'running');

  query.emit(result({ queued: 0 }));
  await settle();
  assert.equal(summaryOf(session).status, 'idle');
});

test('an interrupt cancels approvals and marks the turn as interrupted', async () => {
  const { session, query } = await startSession({ prompt: 'go' });
  const asking = query.ask('Bash', {});
  await session.interrupt();
  assert.equal(query.calls.interrupt, 1);
  assert.equal((await asking).interrupt, true);
  query.emit(result({ subtype: 'error_during_execution', isError: true }));
  await settle();
  const turnEnd = findEvent(session, 'turn_end');
  assert.equal(turnEnd.subtype, 'interrupted');
  assert.equal(turnEnd.ok, false);
  assert.ok(
    eventsOf(session).some((event) => event.type === 'notice' && event.text === 'Interrupted'),
  );

  query.emit(result());
  await settle();
  assert.equal(
    eventsOf(session)
      .filter((event) => event.type === 'turn_end')
      .at(-1)?.subtype,
    'success',
  );
});

test('a rejected interrupt does not mark the next turn as interrupted', async () => {
  const { session, query } = await startSession({ prompt: 'go' });
  query.interruptError = new Error('transport closed');
  await assert.rejects(session.interrupt(), /transport closed/);
  query.emit(result());
  await settle();
  const turnEnd = findEvent(session, 'turn_end');
  assert.equal(turnEnd.subtype, 'success');
  assert.equal(turnEnd.ok, true);
});

test('interrupting an idle session does nothing', async () => {
  const { session, query } = await startSession();
  await session.interrupt();
  assert.equal(query.calls.interrupt, 0);
});

test('only a running turn or a pending request can be interrupted', async () => {
  const cases = {
    idle: { prepare: async () => {}, calls: 0 },
    'background work only': {
      prepare: async (/** @type {any} */ query) => {
        query.emit(backgroundTasks([{ id: 'bash-1' }]));
        await settle();
      },
      calls: 0,
    },
    'running turn': {
      prepare: async (/** @type {any} */ query) => {
        query.emit(sessionState('running'));
        await settle();
      },
      calls: 1,
    },
  };
  for (const [name, { prepare, calls }] of Object.entries(cases)) {
    const { session, query } = await startSession();
    await prepare(query);
    await session.interrupt();
    assert.equal(query.calls.interrupt, calls, name);
  }
});

test('only an error result after an interrupt request is labelled interrupted', async () => {
  const cases = {
    'error result': {
      message: () => result({ subtype: 'error_during_execution', isError: true }),
      subtype: 'interrupted',
      ok: false,
    },
    'success that beat the interrupt': { message: () => result(), subtype: 'success', ok: true },
  };
  for (const [name, { message, subtype, ok }] of Object.entries(cases)) {
    const { session, query } = await startSession({ prompt: 'go' });
    await session.interrupt();
    query.emit(message());
    await settle();
    assert.deepEqual(
      turnEnds(session).map((event) => [event.subtype, event.ok]),
      [[subtype, ok]],
      name,
    );
  }
});

test('an idle report clears the interrupt request so that a later failure keeps its subtype', async () => {
  const { session, query } = await startSession({ prompt: 'go' });
  await session.interrupt();
  query.emit(sessionState('idle'));
  await settle();
  session.send('next');
  query.emit(result({ subtype: 'error_during_execution', isError: true }));
  await settle();
  assert.deepEqual(
    turnEnds(session).map((event) => event.subtype),
    ['error_during_execution'],
  );
});

test('Esc reaches Claude Code while a send is still on its way', async () => {
  const cases = {
    'a stale idle report after the send': { steps: [sessionState('idle')], calls: 1 },
    'idle after the turn started': {
      steps: [sessionState('running'), sessionState('idle')],
      calls: 0,
    },
    'idle after the turn ended': { steps: [result(), sessionState('idle')], calls: 0 },
  };
  for (const [name, { steps, calls }] of Object.entries(cases)) {
    const { session, query } = await startSession();
    session.send('go');
    query.emit(...steps);
    await settle();
    await session.interrupt();
    assert.equal(query.calls.interrupt, calls, name);
  }
});

test('messages that wait for Claude Code are capped by count and by bytes', async () => {
  const { session, manager } = await startSession();
  for (let i = 0; i < MAX_QUEUED_MESSAGES; i += 1) {
    session.send(`message ${i}`);
  }
  const before = eventsOf(session).length;
  assert.throws(() => session.send('one too many'), isDomainError('queue_full'));
  assert.equal(eventsOf(session).length, before);

  const heavy = await manager.create({});
  heavy.send('x'.repeat(MAX_QUEUED_BYTES - 10));
  assert.throws(() => heavy.send('x'.repeat(11)), isDomainError('queue_full'));
  heavy.send('x'.repeat(10));
});

test('queued counts the messages behind the running turn, as Claude Code reports them', async () => {
  const { session, query } = await startSession();
  assert.equal(summaryOf(session).queued, 0);
  session.send('first');
  assert.equal(summaryOf(session).queued, 0);
  session.send('second');
  session.send('third');
  assert.equal(summaryOf(session).queued, 2);

  const steps = [
    { name: 'a result with two turns left', message: result({ queued: 2 }), queued: 1 },
    { name: 'a result with one turn left', message: result({ queued: 1 }), queued: 0 },
    { name: 'a result with nothing left', message: result({ queued: 0 }), queued: 0 },
  ];
  for (const { name, message, queued } of steps) {
    query.emit(message);
    await settle();
    assert.equal(summaryOf(session).queued, queued, name);
  }

  session.send('fourth');
  session.send('fifth');
  query.emit(sessionState('idle'));
  await settle();
  assert.equal(summaryOf(session).queued, 0, 'idle');
});

test('room opens as Claude Code takes the messages: a result, its queue count and idle', async () => {
  const cases = {
    'idle clears everything': { message: sessionState('idle'), waiting: 0 },
    'a result with nothing queued': { message: result({ queued: 0 }), waiting: 0 },
    'a result with two still queued': { message: result({ queued: 2 }), waiting: 2 },
    'a result without a count frees one': { message: result(), waiting: MAX_QUEUED_MESSAGES - 1 },
  };
  for (const [name, { message, waiting }] of Object.entries(cases)) {
    const { session, query } = await startSession();
    for (let i = 0; i < MAX_QUEUED_MESSAGES; i += 1) {
      session.send(`message ${i}`);
    }
    query.emit(message);
    await settle();
    for (let i = waiting; i < MAX_QUEUED_MESSAGES; i += 1) {
      session.send(`again ${i}`);
    }
    assert.throws(() => session.send('full'), isDomainError('queue_full'), name);
  }
});

test('waiting lists each queued message until Claude Code reports that it reads it', async () => {
  const { session, query } = await startSession({ prompt: 'first' }, { init: true });
  const queued = session.send('second');
  assert.deepEqual(summaryOf(session).waiting, []);

  query.emit(lifecycle(queued, 'queued'));
  await settle();
  assert.deepEqual(summaryOf(session).waiting, [{ uuid: queued, canSendNow: true }]);
  assert.equal(summaryOf(session).queued, 1);

  query.emit(lifecycle(queued, 'started'));
  await settle();
  assert.deepEqual(summaryOf(session).waiting, []);
  assert.equal(summaryOf(session).queued, 0);
});

test('a queued message can be sent now only when the SDK and Claude Code both take it', async () => {
  const cases = {
    'both do': { canSendNow: true, capabilities: ['interrupt_send_now_v1'], want: true },
    'an SDK without the request': {
      canSendNow: false,
      capabilities: ['interrupt_send_now_v1'],
      want: false,
    },
    'a Claude Code that would interrupt instead': {
      canSendNow: true,
      capabilities: [],
      want: false,
    },
  };
  for (const [name, { canSendNow, capabilities, want }] of Object.entries(cases)) {
    const { session, query } = await startSession({ prompt: 'first' }, { init: { capabilities } });
    query.canSendNow = canSendNow;
    const queued = session.send('second');
    query.emit(lifecycle(queued, 'queued'));
    await settle();

    assert.deepEqual(summaryOf(session).waiting, [{ uuid: queued, canSendNow: want }], name);
    await session.sendNow(queued);
    assert.deepEqual(query.calls.sendNow, want ? [queued] : [], name);
  }
});

test('a message sent now before Claude Code queued it is asked for once it is', async () => {
  const { session, query } = await startSession({ prompt: 'first' }, { init: true });
  const queued = session.send('second');
  await session.sendNow(queued);
  assert.deepEqual(query.calls.sendNow, []);

  query.sendNowError = new Error('refused');
  query.emit(lifecycle(queued, 'queued'));
  await settle();
  assert.deepEqual(query.calls.sendNow, [queued]);
  assert.equal(session.trace.all().at(-1)?.title, 'send now failed');
});

test('a message held behind a command waits for it, and one already read needs nothing', async () => {
  const { session, query } = await startSession({ prompt: 'first' }, { init: true });
  const read = session.send('second');
  query.emit(lifecycle(read, 'queued'), lifecycle(read, 'started'));
  await settle();
  session.send('ls', [], { shell: true });
  const held = session.send('third');

  assert.deepEqual(summaryOf(session).waiting, [{ uuid: held, canSendNow: false }]);
  for (const uuid of [read, held, 'unknown']) {
    await session.sendNow(uuid);
  }
  assert.deepEqual(query.calls.sendNow, []);
});

test('a turn that gave way to a queued message ends as interrupted, not failed', async () => {
  const { session, query } = await startSession({ prompt: 'first' });
  query.emit(
    result({
      subtype: 'error_during_execution',
      isError: true,
      queued: 1,
      terminalReason: 'aborted_streaming',
    }),
  );
  await settle();
  const [turnEnd] = turnEnds(session);
  assert.equal(turnEnd.type === 'turn_end' && turnEnd.subtype, 'interrupted');
  assert.equal(summaryOf(session).status, 'running');
});
