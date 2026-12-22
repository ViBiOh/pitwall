import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_QUEUED_MESSAGES } from '../../src/server/constants.js';
import { isDomainError } from '../helpers/errors.js';
import { eventsOf } from '../helpers/session-events.js';
import { attachment } from '../helpers/images.js';
import { SECRET, WORK_DIR, setupManager } from '../helpers/manager.js';
import { result, sessionState } from '../helpers/sdk-fixtures.js';
import { settle, waitFor } from '../helpers/wait.js';

/** @typedef {import('../../src/server/session.js').LiveSession} LiveSession */
/** @typedef {ReturnType<typeof setupManager>['queries'][number]} FakeQuery */

/**
 * @param {LiveSession} session
 * @param {string} type
 */
const eventsOfType = (session, type) => eventsOf(session).filter((event) => event.type === type);

/**
 * What Claude Code would read next: the text of every content block of the next user message.
 * @param {FakeQuery} query
 */
async function nextTexts(query) {
  const message = await query.nextUserMessage();
  const { content } = message.message;
  return {
    uuid: message.uuid,
    texts:
      typeof content === 'string'
        ? [content]
        : content.map((/** @type {any} */ block) => block.text),
  };
}

/**
 * @param {ReturnType<typeof setupManager>['shell']} shell
 * @param {number} count
 */
const runsStarted = (shell, count) => waitFor(() => shell.runs.length === count, `${count} runs`);

test('a ! command runs at once in an idle session and its output goes to Claude', async () => {
  const { manager, queries, shell } = setupManager({ env: { SHELL: '/bin/zsh' } });
  const session = await manager.create({});
  const uuid = session.send('ls <dir>', [], { shell: true });
  assert.deepEqual(
    shell.runs.map((run) => run.command),
    ['ls <dir>'],
  );
  assert.equal(shell.created[0].cwd, WORK_DIR);
  assert.equal(shell.created[0].env.SHELL, '/bin/zsh');
  assert.equal(shell.created[0].scrub?.(`x ${SECRET}`), 'x [redacted]');
  assert.deepEqual(eventsOfType(session, 'shell'), [
    { type: 'shell', uuid, command: 'ls <dir>', seq: 1, ts: eventsOf(session)[0].ts },
  ]);
  assert.equal(session.summary().status, 'running');
  assert.equal(session.summary().queued, 0);

  shell.runs[0].finish({ stdout: 'a<b>&c\n', stderr: 'warn', exitCode: 2 });
  assert.deepEqual(await nextTexts(queries[0]), {
    uuid,
    texts: [
      '<bash-input>ls <dir></bash-input>',
      '<bash-stdout>a<b>&c\n</bash-stdout><bash-stderr>warn</bash-stderr>',
    ],
  });
  const [ended] = eventsOfType(session, 'shell_result');
  assert.deepEqual(
    { ...ended, seq: 0, ts: 0 },
    {
      type: 'shell_result',
      uuid,
      stdout: 'a<b>&c\n',
      stderr: 'warn',
      exitCode: 2,
      signal: null,
      timedOut: false,
      cancelled: false,
      truncated: false,
      durationMs: 5,
      seq: 0,
      ts: 0,
    },
  );
  assert.equal(session.summary().status, 'running');
  const traced = JSON.stringify(session.trace.all());
  assert.ok(traced.includes('shell exit 2'));
  assert.equal(traced.includes('ls'), false);
  assert.equal(traced.includes('warn'), false);

  queries[0].emit(result({ queued: 0 }));
  await waitFor(() => session.summary().status === 'idle', 'the turn to end');
});

test('closing a session stops what its commands left in the background', async () => {
  const { manager, shell } = setupManager();
  const session = await manager.create({});
  assert.equal(shell.closed.count, 0);
  session.close();
  assert.equal(shell.closed.count, 1);
});

test('a command sent during a turn waits for it, and later messages wait for the command', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({ prompt: 'first' });
  const [query] = queries;
  const commandUuid = session.send('make test', [], { shell: true });
  const afterUuid = session.send('then explain');
  assert.equal(shell.runs.length, 0);
  assert.equal(session.summary().queued, 2);
  assert.deepEqual((await nextTexts(query)).texts, ['first']);

  const steps = [
    { name: 'a result with a turn still queued', message: result({ queued: 1 }), started: 0 },
    { name: 'a result with nothing queued', message: result({ queued: 0 }), started: 1 },
  ];
  for (const { name, message, started } of steps) {
    query.emit(message);
    await settle();
    assert.equal(shell.runs.length, started, name);
  }
  assert.equal(session.summary().status, 'running');
  assert.equal(session.summary().queued, 1);

  shell.runs[0].finish({ stdout: 'ok' });
  assert.deepEqual(await nextTexts(query), {
    uuid: commandUuid,
    texts: [
      '<bash-input>make test</bash-input>',
      '<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>',
    ],
  });
  assert.deepEqual(await nextTexts(query), { uuid: afterUuid, texts: ['then explain'] });
  assert.deepEqual(
    eventsOf(session).map((event) => event.type),
    ['user', 'shell', 'user', 'turn_end', 'turn_end', 'shell_result'],
  );
});

test('an idle report also starts a held command', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({ prompt: 'first' });
  session.send('pwd', [], { shell: true });
  queries[0].emit(sessionState('running'));
  await settle();
  assert.equal(shell.runs.length, 0);
  queries[0].emit(sessionState('idle'));
  await runsStarted(shell, 1);
});

test('a result without a queued count also starts a held command', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({ prompt: 'first' });
  session.send('pwd', [], { shell: true });
  await settle();
  assert.equal(shell.runs.length, 0);
  queries[0].emit(result());
  await runsStarted(shell, 1);
});

test('commands run one at a time, each after the turn that answers the one before', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({});
  const [query] = queries;
  session.send('one', [], { shell: true });
  session.send('between');
  session.send('two', [], { shell: true });
  assert.equal(shell.runs.length, 1);
  assert.equal(session.summary().queued, 2);

  shell.runs[0].finish();
  assert.deepEqual((await nextTexts(query)).texts[0], '<bash-input>one</bash-input>');
  assert.deepEqual((await nextTexts(query)).texts, ['between']);
  assert.equal(shell.runs.length, 1, 'the second command waits for Claude');
  query.emit(result({ queued: 0 }));
  await runsStarted(shell, 2);
  assert.equal(shell.runs[1].command, 'two');
});

test('a pending request holds a command back', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({});
  const asking = queries[0].ask('Bash', { command: 'ls' });
  session.send('pwd', [], { shell: true });
  assert.equal(shell.runs.length, 0);
  assert.equal(session.summary().status, 'awaiting');
  await session.interrupt();
  await asking;
});

test('held messages count toward the queue limit, and Claude Code reports never free them', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({ prompt: 'busy' });
  session.send('cmd', [], { shell: true });
  for (let i = 2; i < MAX_QUEUED_MESSAGES; i += 1) {
    session.send(`message ${i}`);
  }
  assert.throws(() => session.send('one too many'), isDomainError('queue_full'));
  assert.throws(() => session.send('ls', [], { shell: true }), isDomainError('queue_full'));
  queries[0].emit(result({ queued: 0 }));
  await runsStarted(shell, 1);
  // The command left the line, the messages behind it did not
  session.send('room for one');
  session.send('room for two');
  assert.throws(() => session.send('full again'), isDomainError('queue_full'));
});

test('a command is refused with attachments or blank, and the session stays as it was', async () => {
  const { manager, shell } = setupManager();
  const session = await manager.create({});
  const cases = {
    'with an image': () => session.send('ls', [attachment()], { shell: true }),
    'with a file': () => session.send('ls', [{ name: 'a.json', text: '{}' }], { shell: true }),
    blank: () => session.send('  ', [], { shell: true }),
  };
  for (const [name, call] of Object.entries(cases)) {
    assert.throws(call, isDomainError('bad_request'), name);
  }
  assert.equal(shell.runs.length, 0);
  assert.deepEqual(eventsOf(session), []);
});

test('an interrupt kills the running command and drops everything held, without asking Claude Code', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({});
  const [query] = queries;
  const runningUuid = session.send('sleep 60', [], { shell: true });
  const heldUuid = session.send('sleep 61', [], { shell: true });
  session.send('after both');
  await session.interrupt();
  assert.equal(query.calls.interrupt, 0);
  assert.equal(shell.runs[0].kills, 1);
  assert.deepEqual(
    eventsOfType(session, 'shell_result').map(({ uuid, cancelled, exitCode }) => [
      uuid,
      cancelled,
      exitCode,
    ]),
    [[heldUuid, true, null]],
  );
  assert.equal(session.summary().status, 'running', 'until the command is gone');

  assert.equal(session.summary().queued, 0);
  assert.equal(
    eventsOfType(session, 'notice').at(-1)?.text,
    'Interrupted, 1 queued message dropped',
  );

  shell.runs[0].finish({ stdout: 'partial', signal: 'SIGTERM', exitCode: null });
  await waitFor(() => eventsOfType(session, 'shell_result').length === 2, 'the killed result');
  // The message typed after the commands never reaches Claude Code: the next one comes first
  session.send('next');
  assert.deepEqual(await nextTexts(query), { uuid: uuidOf(session, 'next'), texts: ['next'] });
  assert.deepEqual(
    eventsOfType(session, 'shell_result').map(({ uuid, cancelled, stdout }) => [
      uuid,
      cancelled,
      stdout,
    ]),
    [
      [heldUuid, true, ''],
      [runningUuid, true, 'partial'],
    ],
  );
  assert.equal(shell.runs.length, 1);
  assert.ok(session.trace.all().some((entry) => entry.title === 'shell cancelled'));

  // Nothing was asked of Claude Code, so a later failure keeps its own label
  query.emit(result({ subtype: 'error_during_execution', isError: true }));
  await settle();
  assert.equal(eventsOfType(session, 'turn_end').at(-1)?.subtype, 'error_during_execution');
});

test('a command that ended as the interrupt came still counts as cancelled', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({});
  session.send('true', [], { shell: true });
  await session.interrupt();
  shell.runs[0].finish({ cancelled: false, exitCode: 0 });
  await waitFor(() => eventsOfType(session, 'shell_result').length === 1, 'the result');
  assert.equal(eventsOfType(session, 'shell_result')[0].cancelled, true);
  session.send('plain');
  assert.deepEqual((await nextTexts(queries[0])).texts, ['plain']);
});

test('an interrupt during a turn drops what Claude Code queued and what waits behind a command', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({ prompt: 'busy' });
  const [query] = queries;
  const queuedUuid = session.send('queued in Claude Code');
  const uuid = session.send('ls', [], { shell: true });
  session.send('behind the command');
  query.interruptReceipt = { still_queued: [], cancelled: [queuedUuid] };
  await session.interrupt();
  assert.equal(query.calls.interrupt, 1);
  assert.deepEqual(query.interruptOptions, [{ cancelQueued: true }]);
  assert.deepEqual(
    eventsOfType(session, 'shell_result').map((event) => [event.uuid, event.cancelled]),
    [[uuid, true]],
  );
  assert.equal(
    eventsOfType(session, 'notice').at(-1)?.text,
    'Interrupted, 2 queued messages dropped',
  );
  query.emit(result({ subtype: 'error_during_execution', isError: true, queued: 0 }));
  await settle();
  assert.equal(shell.runs.length, 0);
  assert.deepEqual((await nextTexts(query)).texts, ['busy']);
  assert.deepEqual((await nextTexts(query)).texts, ['queued in Claude Code']);
  session.send('after the stop');
  assert.deepEqual((await nextTexts(query)).texts, ['after the stop']);
});

test('closing the session kills the running command and drops what is held', async () => {
  const { manager, shell } = setupManager();
  const session = await manager.create({});
  session.send('sleep 60', [], { shell: true });
  session.send('next', [], { shell: true });
  manager.close(session.id);
  assert.equal(shell.runs[0].kills, 1);
  shell.runs[0].finish({ stdout: 'late' });
  await settle();
  assert.equal(shell.runs.length, 1);
  assert.deepEqual(eventsOfType(session, 'shell_result'), []);
});

test('a failed session kills the running command and ends every command', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({});
  const running = session.send('sleep 60', [], { shell: true });
  const held = session.send('next', [], { shell: true });
  queries[0].fail(new Error('exploded'));
  await waitFor(() => session.summary().status === 'failed', 'the failure');
  assert.equal(shell.runs[0].kills, 1);
  shell.runs[0].finish({ stdout: 'late' });
  await settle();
  assert.deepEqual(
    eventsOfType(session, 'shell_result').map((event) => [event.uuid, event.cancelled]),
    [
      [running, true],
      [held, true],
    ],
  );
  assert.equal(shell.runs.length, 1);
});

test('a new or resumed session can start with a command', async () => {
  const pastId = '11111111-1111-4111-8111-111111111111';
  const { manager, shell } = setupManager({
    agentOptions: { past: [{ sessionId: pastId, summary: 'old', lastModified: 1, cwd: WORK_DIR }] },
  });
  const fresh = await manager.create({ prompt: 'git status', shell: true });
  assert.equal(fresh.summary().title, '!git status');
  assert.deepEqual(
    eventsOfType(fresh, 'shell').map((event) => event.command),
    ['git status'],
  );
  await manager.create({ resume: pastId, prompt: 'git log -1', shell: true });
  assert.deepEqual(
    shell.runs.map((run) => run.command),
    ['git status', 'git log -1'],
  );
});

/**
 * @param {LiveSession} session
 * @param {string} text
 */
function uuidOf(session, text) {
  return eventsOfType(session, 'user').find((event) => event.text === text)?.uuid;
}

test('an interrupt that cancels every send Claude Code never started leaves the session idle', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({});
  const [query] = queries;
  const queuedUuid = session.send('never started');
  const commandUuid = session.send('ls', [], { shell: true });
  assert.equal(session.summary().status, 'running');
  query.interruptReceipt = { still_queued: [], cancelled: [queuedUuid] };
  await session.interrupt();
  assert.equal(session.summary().status, 'idle');
  assert.equal(session.summary().queued, 0);
  assert.deepEqual(
    eventsOfType(session, 'shell_result').map((event) => [event.uuid, event.cancelled]),
    [[commandUuid, true]],
  );

  session.send('pwd', [], { shell: true });
  assert.equal(shell.runs.length, 1);

  // A late idle report changes nothing
  query.emit(sessionState('idle'));
  await settle();
  assert.equal(session.summary().queued, 0);
});

test('an interrupt that leaves a started turn running keeps the session busy', async () => {
  const { manager, queries } = setupManager();
  const session = await manager.create({ prompt: 'busy' });
  const [query] = queries;
  query.emit(sessionState('running'));
  await settle();
  const queuedUuid = session.send('queued');
  query.interruptReceipt = { still_queued: [], cancelled: [queuedUuid] };
  await session.interrupt();
  assert.equal(session.summary().status, 'running');
  query.emit(result({ subtype: 'error_during_execution', isError: true, queued: 0 }));
  await settle();
  assert.equal(session.summary().status, 'idle');
});

test('a command held behind a link request starts once the request is answered', async () => {
  const { manager, queries, shell } = setupManager();
  const session = await manager.create({});
  const [query] = queries;
  const answered = query.elicit({
    serverName: 'github',
    mode: 'url',
    url: 'https://github.com/login',
    message: 'Sign in',
  });
  session.send('pwd', [], { shell: true });
  assert.equal(shell.runs.length, 0);
  session.broker.cancelAll();
  await answered;
  assert.equal(shell.runs.length, 1);
});
