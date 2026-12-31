import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_QUEUED_BYTES, MAX_QUEUED_MESSAGES } from '../../src/server/constants.js';
import { createOutbox } from '../../src/server/outbox.js';
import { isDomainError } from '../helpers/errors.js';
import { createFakeShell } from '../helpers/fake-shell.js';
import { attachment } from '../helpers/images.js';
import { waitFor } from '../helpers/wait.js';

function setup() {
  const fake = createFakeShell();
  const state = { idle: true, activity: 0, changes: 0 };
  /** @type {any[]} */
  const events = [];
  /** @type {{uuid: string, content: any}[]} */
  const delivered = [];
  /** @type {string[]} */
  const traces = [];
  const outbox = createOutbox({
    runner: fake.createShell({ env: {}, cwd: '/tmp' }),
    append: (event) => events.push(event),
    deliver: (uuid, content) => delivered.push({ uuid, content }),
    agentIdle: () => state.idle,
    onChange: () => {
      state.changes += 1;
    },
    onActivity: () => {
      state.activity += 1;
    },
    trace: (title) => traces.push(title),
    traceFailure: (title) => traces.push(title),
  });
  return { outbox, fake, state, events, delivered, traces };
}

test('a message goes straight to Claude Code when nothing is held', () => {
  const { outbox, delivered } = setup();

  outbox.sendMessage('one', 'hello', []);

  assert.deepEqual(
    delivered.map(({ uuid }) => uuid),
    ['one'],
  );
  assert.equal(outbox.heldCount, 0);
});

test('a command starts only once Claude Code is idle, and holds what follows', async () => {
  const { outbox, fake, state, events, delivered, traces } = setup();
  state.idle = false;

  outbox.holdShell('cmd', 'ls');
  outbox.drain();
  assert.equal(fake.runs.length, 0);
  assert.equal(outbox.heldCount, 1);

  state.idle = true;
  outbox.drain();
  assert.equal(fake.runs.length, 1);
  assert.equal(outbox.running, true);

  outbox.sendMessage('after', 'then this', []);
  assert.equal(outbox.heldCount, 1);
  assert.deepEqual(delivered, []);

  fake.runs[0].finish({ stdout: 'out' });
  await waitFor(() => delivered.length === 2, 'command output and held message');

  assert.deepEqual(
    delivered.map(({ uuid }) => uuid),
    ['cmd', 'after'],
  );
  assert.equal(outbox.running, false);
  assert.equal(events[0].type, 'shell_result');
  assert.equal(events[0].uuid, 'cmd');
  assert.deepEqual(traces, ['shell exit 0']);
  assert.equal(state.activity, 1);
});

test('a cancelled command is not sent to Claude Code and its result says so', async () => {
  const { outbox, fake, events, delivered } = setup();
  outbox.holdShell('cmd', 'sleep 9');
  outbox.drain();

  outbox.cancelAll();
  fake.runs[0].finish();
  await waitFor(() => events.length === 1, 'result');

  assert.equal(fake.runs[0].kills, 1);
  assert.equal(events[0].cancelled, true);
  assert.deepEqual(delivered, []);
});

test('cancelling drops held messages and reports held commands as never run', () => {
  const { outbox, state, events } = setup();
  state.idle = false;
  outbox.holdShell('first', 'ls');
  outbox.holdShell('second', 'pwd');
  outbox.sendMessage('note', 'text', []);

  const dropped = outbox.cancelAll();

  assert.equal(dropped, 1);
  assert.equal(outbox.heldCount, 0);
  assert.deepEqual(
    events.map(({ uuid, cancelled, exitCode }) => ({ uuid, cancelled, exitCode })),
    [
      { uuid: 'first', cancelled: true, exitCode: null },
      { uuid: 'second', cancelled: true, exitCode: null },
    ],
  );
});

test('a failure kills the running command and reports every command as never run', () => {
  const { outbox, fake, state, events } = setup();
  outbox.holdShell('running', 'sleep 9');
  outbox.drain();
  state.idle = false;
  outbox.holdShell('held', 'ls');

  outbox.fail();

  assert.equal(fake.runs[0].kills, 1);
  assert.equal(outbox.running, false);
  assert.equal(outbox.heldCount, 0);
  assert.deepEqual(
    events.map(({ uuid, cancelled }) => ({ uuid, cancelled })),
    [
      { uuid: 'running', cancelled: true },
      { uuid: 'held', cancelled: true },
    ],
  );
});

test('a result that lands after a failure adds nothing', async () => {
  const { outbox, fake, events, delivered } = setup();
  outbox.holdShell('running', 'sleep 9');
  outbox.drain();
  outbox.fail();
  const logged = events.length;

  fake.runs[0].finish();
  await Promise.resolve();

  assert.equal(events.length, logged);
  assert.deepEqual(delivered, []);
});

test('closing kills the running command and logs nothing', async () => {
  const { outbox, fake, events, delivered } = setup();
  outbox.holdShell('cmd', 'sleep 9');
  outbox.drain();

  outbox.close();
  fake.runs[0].finish();
  await Promise.resolve();

  assert.equal(fake.runs[0].kills, 1);
  assert.deepEqual(events, []);
  assert.deepEqual(delivered, []);
});

test('without a report on each message, the turn counts of the agent say how many wait', () => {
  const { outbox } = setup();
  for (const name of ['a', 'b', 'c', 'd']) {
    outbox.sendMessage(name, name, []);
  }
  assert.equal(outbox.queuedCount(true), 3);
  assert.equal(outbox.queuedCount(false), 0);
  assert.deepEqual(outbox.waitingMessages(), []);

  outbox.dropAnswered(3);
  assert.equal(outbox.queuedCount(true), 2);

  outbox.dropAnswered(null);
  assert.equal(outbox.queuedCount(true), 1);

  outbox.forgetQueued();
  assert.equal(outbox.queuedCount(true), 0);
});

test('the reports of the agent say which messages wait, and turn counts no longer matter', () => {
  const { outbox } = setup();
  for (const name of ['a', 'b', 'c']) {
    outbox.sendMessage(name, name, []);
    outbox.reported(name, true);
  }
  outbox.reported('a', false);
  outbox.dropAnswered(0);

  assert.equal(outbox.queuedCount(true), 2);
  assert.deepEqual(outbox.waitingMessages(), [
    { uuid: 'b', held: false },
    { uuid: 'c', held: false },
  ]);

  outbox.holdShell('cmd', 'ls');
  outbox.sendMessage('d', 'd', []);
  assert.equal(outbox.queuedCount(true), 4);
  assert.deepEqual(outbox.waitingMessages().at(-1), { uuid: 'd', held: true });

  outbox.fail();
  assert.deepEqual(outbox.waitingMessages(), []);
});

test('a message is asked to go now once the agent has it queued', () => {
  /** @type {Record<string, {arrange: (outbox: ReturnType<typeof setup>['outbox']) => void, now: boolean, onReport: boolean}>} */
  const cases = {
    'queued at the agent': {
      arrange: (outbox) => {
        outbox.sendMessage('one', 'hello', []);
        outbox.reported('one', true);
      },
      now: true,
      onReport: false,
    },
    'still on its way to the agent': {
      arrange: (outbox) => outbox.sendMessage('one', 'hello', []),
      now: false,
      onReport: true,
    },
    'already read': {
      arrange: (outbox) => {
        outbox.sendMessage('one', 'hello', []);
        outbox.reported('one', false);
      },
      now: false,
      onReport: false,
    },
    'held behind a command': {
      arrange: (outbox) => {
        outbox.holdShell('cmd', 'ls');
        outbox.sendMessage('one', 'hello', []);
      },
      now: false,
      onReport: false,
    },
    'never sent': { arrange: () => {}, now: false, onReport: false },
  };
  for (const [name, { arrange, now, onReport }] of Object.entries(cases)) {
    const { outbox } = setup();
    arrange(outbox);
    assert.equal(outbox.wantNow('one'), now, name);
    assert.equal(outbox.reported('one', true), onReport, name);
    assert.equal(outbox.reported('one', true), false, `${name}, reported again`);
  }
});

test('the queue is limited by count and by bytes, counted as UTF-8', () => {
  /** @type {Record<string, {fill: (outbox: ReturnType<typeof setup>['outbox']) => void, text: string, attachments?: any[]}>} */
  const cases = {
    'too many messages': {
      fill: (outbox) => {
        for (let i = 0; i < MAX_QUEUED_MESSAGES; i++) {
          outbox.sendMessage(`m${i}`, 'x', []);
        }
      },
      text: 'x',
    },
    'too many bytes of text': {
      fill: (outbox) => outbox.sendMessage('big', 'x'.repeat(MAX_QUEUED_BYTES - 10), []),
      text: 'x'.repeat(11),
    },
    'multi byte characters weigh more than their length': {
      fill: (outbox) => outbox.sendMessage('big', 'x'.repeat(MAX_QUEUED_BYTES - 10), []),
      text: 'é'.repeat(6),
    },
    'an image': {
      fill: (outbox) => outbox.sendMessage('big', 'x'.repeat(MAX_QUEUED_BYTES - 10), []),
      text: '',
      attachments: [attachment()],
    },
    'a file': {
      fill: (outbox) => outbox.sendMessage('big', 'x'.repeat(MAX_QUEUED_BYTES - 10), []),
      text: '',
      attachments: [{ name: 'a.json', text: 'é'.repeat(6) }],
    },
  };

  for (const [name, { fill, text, attachments = [] }] of Object.entries(cases)) {
    const { outbox } = setup();
    fill(outbox);
    assert.throws(() => outbox.assertRoom(text, attachments), isDomainError('queue_full'), name);
  }
});

test('held items count against the queue', () => {
  const { outbox, state } = setup();
  state.idle = false;
  for (let i = 0; i < MAX_QUEUED_MESSAGES; i++) {
    outbox.holdShell(`c${i}`, 'ls');
  }

  assert.throws(() => outbox.assertRoom('one more', []), isDomainError('queue_full'));
});
