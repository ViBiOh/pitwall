import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactCommand, createPiPrompts, toPrompt } from '../../src/server/pi-prompts.js';
import { settle } from '../helpers/wait.js';

/**
 * @typedef {Record<string, any>} PiRecord
 * @typedef {(command: PiRecord) => unknown} Answer
 */

/** @param {Record<string, Answer>} [answers] by command type; the default answer is a started prompt */
function setup(answers = {}) {
  /** @type {PiRecord[]} */
  const sent = [];
  /** @type {any[]} */
  const outputs = [];
  /** @type {string[]} */
  const failures = [];
  /** @type {Map<string, number>} */
  const sentAt = new Map();
  /** @type {Array<{command: PiRecord, resolve: (data: unknown) => void, reject: (err: Error) => void}>} */
  const held = [];
  const prompts = createPiPrompts({
    request: (command) => {
      sent.push(command);
      const answer = answers[String(command.type)];
      if (answer !== undefined) {
        return Promise.resolve().then(() => answer(command));
      }
      return new Promise((resolve, reject) => held.push({ command, resolve, reject }));
    },
    emit: (batch) => outputs.push(...batch),
    failed: (title) => failures.push(title),
    sentAt,
  });
  return { prompts, sent, outputs, failures, sentAt, held };
}

const IDLE = { kind: 'state', state: 'idle' };

test('a message becomes one text and its images, the text blocks joined', () => {
  const image = {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
  };
  const cases = {
    text: ['hi', { message: 'hi' }],
    blocks: [
      [{ type: 'text', text: 'a' }, image, { type: 'text', text: 'b' }],
      { message: 'a\n\nb', images: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }] },
    ],
    'an image with no source': [[{ type: 'image' }], { message: '' }],
    'another value': [null, { message: '' }],
  };
  for (const [name, [content, expected]] of Object.entries(cases)) {
    assert.deepEqual(toPrompt(content), expected, name);
  }
});

test('only a plain /compact message is the compact command', () => {
  const image = { type: 'image', source: { media_type: 'image/png', data: 'AAAA' } };
  const cases = {
    plain: ['/compact', { type: 'compact' }],
    'with instructions': [
      ' /compact keep the tests ',
      { type: 'compact', customInstructions: 'keep the tests' },
    ],
    'in a block': [[{ type: 'text', text: '/compact' }], { type: 'compact' }],
    'with an image': [[{ type: 'text', text: '/compact' }, image], null],
    'another command': ['/compactor', null],
    'a sentence': ['please /compact', null],
  };
  for (const [name, [content, expected]] of Object.entries(cases)) {
    assert.deepEqual(compactCommand(content), expected, name);
  }
});

test('a prompt goes to pi as a follow up, whose queue an interrupt drops', async () => {
  const dispositions = ['started', 'queued', 'queued', 'queued'];
  const { prompts, sent } = setup({
    prompt: () => ({ disposition: dispositions.shift() }),
    clear_queue: () => ({ steering: ['b'], followUp: ['c'] }),
    abort: () => undefined,
  });
  prompts.observe({ type: 'agent_start' });
  for (const uuid of ['one', 'two', 'three', 'four']) {
    prompts.deliver(uuid, `message ${uuid}`);
  }
  await settle();
  assert.deepEqual(sent[0], {
    type: 'prompt',
    message: 'message one',
    streamingBehavior: 'followUp',
  });
  assert.deepEqual(await prompts.interrupt(), ['three', 'four']);
  assert.deepEqual(
    sent.slice(4).map((command) => command.type),
    ['clear_queue', 'abort'],
  );
  assert.deepEqual(await prompts.interrupt(), []);
});

test('an interrupt drops the messages held for a compaction and goes on when the queue stays', async () => {
  const { prompts, sent, failures, held } = setup({
    clear_queue: () => {
      throw new Error('refused');
    },
    abort: () => undefined,
  });
  prompts.deliver('compact', '/compact');
  prompts.deliver('held', 'later');
  assert.deepEqual(await prompts.interrupt(), ['held']);
  assert.deepEqual(failures, ['clear_queue refused']);
  assert.deepEqual(
    sent.map((command) => command.type),
    ['compact', 'clear_queue', 'abort'],
  );
  held[0].resolve(undefined);
  await settle();
  assert.equal(sent.length, 3);
});

test('a refused prompt says so and, when no run goes, leaves the session idle', async () => {
  /** @type {Record<string, [boolean, object[]]>} */
  const cases = { 'between runs': [false, [IDLE]], 'during a run': [true, []] };
  for (const [name, [running, extra]] of Object.entries(cases)) {
    const { prompts, outputs, failures } = setup({
      prompt: () => {
        throw new Error('no model');
      },
    });
    if (running) {
      prompts.observe({ type: 'agent_start' });
    }
    prompts.deliver('one', 'hi');
    await settle();
    assert.deepEqual(failures, ['prompt refused'], name);
    assert.deepEqual(
      outputs,
      [
        {
          kind: 'event',
          event: { type: 'notice', level: 'error', text: 'pi refused the message: no model' },
        },
        ...extra,
      ],
      name,
    );
  }
});

test('a command an extension handled leaves the session idle when no run started', async () => {
  /** @type {Record<string, [boolean, object[]]>} */
  const cases = { 'between runs': [false, [IDLE]], 'during a run': [true, []] };
  for (const [name, [running, expected]] of Object.entries(cases)) {
    const { prompts, outputs } = setup({ prompt: () => ({ disposition: 'handled' }) });
    if (running) {
      prompts.observe({ type: 'agent_start' });
    }
    prompts.deliver('one', '/subagents');
    await settle();
    assert.deepEqual(outputs, expected, name);
  }
});

test('a compaction waits for the run to end, holds the messages sent meanwhile and then sends them', async () => {
  const { prompts, sent, outputs, held } = setup({
    prompt: () => ({ disposition: 'started' }),
  });
  /** @type {PiRecord[]} */
  const commands = sent;
  prompts.observe({ type: 'agent_start' });
  prompts.deliver('c1', '/compact');
  assert.deepEqual(sent, [], 'refused during a run');
  assert.equal(outputs[0].event.level, 'warn');

  prompts.observe({ type: 'agent_settled' });
  prompts.deliver('c2', '/compact');
  prompts.deliver('p1', 'first');
  prompts.deliver('p2', 'second');
  assert.deepEqual(sent, [{ type: 'compact' }]);
  held[0].resolve({});
  await settle();
  assert.deepEqual(
    commands.slice(1).map((command) => command.message),
    ['first', 'second'],
  );
});

test('a compaction that held nothing leaves the session idle, and one that fails is traced', async () => {
  const { prompts, outputs, failures } = setup({
    compact: () => {
      throw new Error('too short');
    },
  });
  prompts.deliver('c1', '/compact');
  await settle();
  assert.deepEqual(failures, ['compact failed']);
  assert.deepEqual(outputs, [IDLE]);
});

test('a send with images is tied to the time pi stamps on its message, until released', async () => {
  const { prompts, sentAt } = setup({ prompt: () => ({ disposition: 'started' }) });
  const image = { type: 'image', source: { media_type: 'image/png', data: 'AAAA' } };
  prompts.deliver('with-image', [{ type: 'text', text: 'look' }, image]);
  prompts.deliver('plain', 'hello');
  await settle();
  const echo = (/** @type {string} */ text, /** @type {number} */ timestamp, images = 1) => ({
    type: 'message_end',
    message: {
      role: 'user',
      timestamp,
      content: [
        { type: 'text', text },
        ...Array.from({ length: images }, () => ({ type: 'image' })),
      ],
    },
  });
  prompts.observe(echo('another', 5));
  prompts.observe(echo('look', 6, 2));
  assert.deepEqual([...sentAt], [], 'another text or another number of images');
  prompts.observe(echo('look\n\nresized from 4000x3000', 7));
  assert.deepEqual([...sentAt], [['with-image', 7]]);
  prompts.observe(echo('look', 8));
  assert.deepEqual([...sentAt], [['with-image', 7]], 'a send is tied once');
  prompts.release();
  assert.deepEqual([...sentAt], []);
});

test('a refused send with images is forgotten', async () => {
  const { prompts, sentAt } = setup({
    prompt: () => {
      throw new Error('no');
    },
  });
  prompts.deliver('with-image', [
    { type: 'text', text: 'look' },
    { type: 'image', source: { media_type: 'image/png', data: 'AAAA' } },
  ]);
  await settle();
  prompts.observe({
    type: 'message_end',
    message: {
      role: 'user',
      timestamp: 1,
      content: [{ type: 'text', text: 'look' }, { type: 'image' }],
    },
  });
  assert.deepEqual([...sentAt], []);
});
