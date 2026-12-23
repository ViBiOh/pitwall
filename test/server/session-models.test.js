import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDomainError } from '../helpers/errors.js';
import { WORK_DIR, setupManager } from '../helpers/manager.js';
import { init, result } from '../helpers/sdk-fixtures.js';
import { startSession } from '../helpers/session.js';
import { settle } from '../helpers/wait.js';

/** @typedef {import('../../src/server/session.js').LiveSession} LiveSession */

/** @param {LiveSession} session */
const summaryOf = (session) => session.summary();

test('a session loads its models and measures the context once, before any message', async () => {
  const pastId = '11111111-1111-4111-8111-111111111111';
  /** @type {Record<string, {resume?: string, prompt?: string}>} */
  const cases = {
    'a new session with nothing sent': {},
    'a new session with a prompt': { prompt: 'go' },
    'a resumed session': { resume: pastId },
  };
  for (const [name, request] of Object.entries(cases)) {
    const { manager, queries } = setupManager({
      agentOptions: {
        past: [{ sessionId: pastId, summary: 'old', lastModified: 1, cwd: WORK_DIR }],
      },
    });
    const session = await manager.create(request);
    await settle();
    assert.deepEqual(
      session.models.map((option) => [option.value, option.resolved, option.name]),
      [
        ['default', 'claude-opus-5-5', 'Default'],
        ['sonnet', 'claude-sonnet-5-5', 'Sonnet'],
      ],
      name,
    );
    assert.deepEqual(
      summaryOf(session).context,
      { percentage: 12, totalTokens: 24_800, maxTokens: 200_000, autoCompact: true },
      name,
    );

    queries[0].emit(init(), init());
    await settle();
    assert.deepEqual(
      [queries[0].calls.supportedModels, queries[0].calls.contextUsage],
      [1, 1],
      name,
    );
  }
});

test('the cost spent before a restart shows until Claude Code reports the total it carries on from', async () => {
  const { session, query } = await startSession({ costUsd: 1.25 });
  assert.equal(summaryOf(session).costUsd, 1.25);
  query.emit(result({ costUsd: 1.75 }));
  await settle();
  assert.deepEqual([summaryOf(session).costUsd, session.liveEntry().costUsd], [1.75, 1.75]);
});

test('a restored model is saved for the next restart before the model list applies it', async () => {
  const { session } = await startSession(
    { model: 'opus' },
    { agentOptions: { models: new Error('no list yet') } },
  );
  await settle();
  assert.equal(session.liveEntry().model, 'opus');
});

test('a model list that fails at start is asked again at init', async () => {
  const { session, query } = await startSession(
    {},
    { agentOptions: { models: new Error('not ready') } },
  );
  /** @type {import('../../src/protocol.js').ModelOption[][]} */
  const reported = [];
  session.onModels((models) => reported.push(models));
  await settle();
  assert.equal(session.models.length, 0);

  query.models = [{ value: 'default', displayName: 'Default', description: '' }];
  query.emit(init(), init());
  await settle();
  assert.deepEqual(
    session.models.map((option) => option.value),
    ['default'],
  );
  assert.deepEqual(reported, [session.models]);
  assert.equal(query.calls.supportedModels, 2);
});

test('every turn end measures the context again', async () => {
  const { session, query } = await startSession({ prompt: 'go' }, { init: true });
  query.contextUsage = { percentage: 60, totalTokens: 120_000, maxTokens: 200_000 };
  query.emit(result());
  await settle();
  assert.equal(summaryOf(session).context?.percentage, 60);
  assert.equal(query.calls.contextUsage, 2);
});

test('a failed measure or model list keeps what was known and lands in the trace', async () => {
  const { session, query } = await startSession({ prompt: 'go' });
  await settle();
  query.contextUsage = new Error('busy');
  query.emit(result());
  await settle();
  assert.equal(summaryOf(session).context?.percentage, 12);

  const unlisted = setupManager({
    agentOptions: { models: new Error('no list'), contextUsage: { percentage: 'x' } },
  });
  const other = await unlisted.manager.create({});
  await settle();
  assert.deepEqual([other.models, summaryOf(other).context], [[], null]);
  assert.deepEqual(
    [...session.trace.all(), ...other.trace.all()]
      .filter((entry) => entry.kind === 'error')
      .map(({ title, detail }) => [title, detail]),
    [
      ['context usage failed', 'busy'],
      ['model list failed', 'no list'],
    ],
  );
});

test('a model asked for at the start is picked once Claude Code offers it', async () => {
  const cases = {
    'an offered model': { model: 'sonnet', picked: ['sonnet'] },
    'a model no longer offered': { model: 'haiku', picked: [] },
    'no model': { model: null, picked: [] },
  };
  for (const [name, { model, picked }] of Object.entries(cases)) {
    const { manager, queries } = setupManager();
    await manager.create({ model });
    queries[0].emit(init());
    await settle();
    assert.deepEqual(queries[0].calls.setModel, picked, name);
  }
});

test('setModel switches to an offered model and measures the new window', async () => {
  const { session, query } = await startSession({}, { init: true });
  query.contextUsage = { percentage: 3, totalTokens: 24_800, maxTokens: 1_000_000 };
  assert.equal(await session.setModel('sonnet'), 'sonnet');
  await settle();
  assert.deepEqual(query.calls.setModel, ['sonnet']);
  assert.deepEqual(
    [summaryOf(session).model, summaryOf(session).context?.maxTokens],
    ['sonnet', 1_000_000],
  );
});

test('before init, the model is the one Claude Code starts on, and init replaces it', async () => {
  /** @type {Record<string, {env?: Record<string, string>, settings?: Record<string, unknown>, settingsError?: Error, shown: string, traced: boolean}>} */
  const cases = {
    'ANTHROPIC_MODEL first': {
      env: { ANTHROPIC_MODEL: 'claude-env' },
      settings: { model: 'sonnet' },
      shown: 'claude-env',
      traced: false,
    },
    'then the model of the settings': {
      settings: { model: 'sonnet' },
      shown: 'sonnet',
      traced: false,
    },
    'else the default': { shown: 'default', traced: false },
    'a model of the settings that is not clean text': {
      settings: { model: 'son\nnet' },
      shown: 'default',
      traced: false,
    },
    'settings that cannot be read': {
      settingsError: new Error('broken'),
      shown: 'default',
      traced: true,
    },
  };
  for (const [name, { env, settings, settingsError, shown, traced }] of Object.entries(cases)) {
    const { session, query } = await startSession(
      {},
      { env, agentOptions: { settings, settingsError } },
    );
    await settle();
    assert.equal(summaryOf(session).model, shown, name);
    assert.equal(session.liveEntry().model, null, `${name}: a guess is not saved for a restart`);
    assert.equal(
      session.trace.all().some((entry) => entry.title === 'start model read failed'),
      traced,
      name,
    );
    query.emit(init({ model: 'claude-opus-5-5' }));
    await settle();
    assert.deepEqual(
      [summaryOf(session).model, session.liveEntry().model],
      ['claude-opus-5-5', 'claude-opus-5-5'],
      name,
    );
  }
});

test('the effort comes from the start, then from init when it reports one', async () => {
  /** @type {Record<string, {effort: import('../../src/protocol.js').EffortLevel | null, reported?: string | null, option: unknown, shown: string | null}>} */
  const cases = {
    'no effort asked nor reported': { effort: null, option: 'medium', shown: 'medium' },
    'a restored effort': { effort: 'max', option: 'max', shown: 'max' },
    'a level init reports': { effort: null, reported: 'xhigh', option: 'medium', shown: 'xhigh' },
    'init reporting no effort parameter': {
      effort: 'low',
      reported: null,
      option: 'low',
      shown: 'low',
    },
  };
  for (const [name, { effort, reported, option, shown }] of Object.entries(cases)) {
    const { session, query } = await startSession({ effort }, { init: { effort: reported } });
    assert.deepEqual(
      [query.options.effort, summaryOf(session).effort, session.liveEntry().effort],
      [option, shown, shown],
      name,
    );
  }
});

test('setEffort applies a level the model takes, or one for a model the list does not know', async () => {
  /** @type {Record<string, {reported: object}>} */
  const cases = {
    'a model that takes the level': { reported: { model: 'claude-opus-5-5' } },
    'a model the list does not know': { reported: {} },
  };
  for (const [name, { reported }] of Object.entries(cases)) {
    const { session, query } = await startSession({}, { init: reported });
    assert.equal(await session.setEffort('max'), 'max', name);
    assert.deepEqual(
      [query.calls.applyFlagSettings, summaryOf(session).effort],
      [[{ effortLevel: 'max' }], 'max'],
      name,
    );
  }
});

test('setEffort and setModel refuse what the model of the session cannot take', async () => {
  /** @type {Record<string, {reported: object, arrange: (query: any) => void, change: (session: LiveSession) => Promise<unknown>, code: import('../../src/server/errors.js').DomainErrorCode, kept: (session: LiveSession) => unknown, was: unknown}>} */
  const cases = {
    'an effort the model does not take': {
      reported: { model: 'claude-sonnet-5-5' },
      arrange: () => {},
      change: (session) => session.setEffort('max'),
      code: 'bad_request',
      kept: (session) => summaryOf(session).effort,
      was: 'medium',
    },
    'an effort Claude Code refuses': {
      reported: { model: 'claude-opus-5-5' },
      arrange: (query) => {
        query.settingsError = new Error('nope');
      },
      change: (session) => session.setEffort('max'),
      code: 'effort_rejected',
      kept: (session) => summaryOf(session).effort,
      was: 'medium',
    },
    'an effort on a failed session': {
      reported: { model: 'claude-opus-5-5' },
      arrange: (query) => query.fail(new Error('gone')),
      change: (session) => session.setEffort('max'),
      code: 'not_live',
      kept: (session) => summaryOf(session).effort,
      was: 'medium',
    },
    'a model the list does not offer': {
      reported: {},
      arrange: () => {},
      change: (session) => session.setModel('haiku'),
      code: 'bad_request',
      kept: (session) => summaryOf(session).model,
      was: 'claude-test',
    },
    'a model Claude Code refuses': {
      reported: {},
      arrange: (query) => {
        query.modelError = new Error('nope');
      },
      change: (session) => session.setModel('sonnet'),
      code: 'model_rejected',
      kept: (session) => summaryOf(session).model,
      was: 'claude-test',
    },
    'a model on a failed session': {
      reported: {},
      arrange: (query) => query.fail(new Error('gone')),
      change: (session) => session.setModel('sonnet'),
      code: 'not_live',
      kept: (session) => summaryOf(session).model,
      was: 'claude-test',
    },
  };
  for (const [name, { reported, arrange, change, code, kept, was }] of Object.entries(cases)) {
    const { session, query } = await startSession({}, { init: reported });
    arrange(query);
    await settle();
    await assert.rejects(change(session), isDomainError(code), name);
    assert.equal(kept(session), was, name);
  }
});

test('a malformed model list or context usage is traced, not thrown', async () => {
  const { session } = await startSession({}, { agentOptions: { models: {}, contextUsage: null } });
  await settle();
  const titles = session.trace.all().map((entry) => entry.title);
  assert.ok(titles.includes('model list failed'));
  assert.ok(titles.includes('context usage failed'));
  assert.equal(session.failed, false);
});
