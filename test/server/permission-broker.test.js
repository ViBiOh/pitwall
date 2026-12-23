import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDomainError } from '../helpers/errors.js';
import { RETRY_APPROVAL_TTL_MS } from '../../src/server/constants.js';
import { createPermissionBroker } from '../../src/server/permission-broker.js';

/**
 * The tests feed loose literals and inspect SDK result unions field by field, so the broker is
 * typed by what the tests need rather than by the SDK signatures.
 * @typedef {object} LooseBroker
 * @property {(name: string, input: Record<string, unknown>, opts: object) => Promise<any>} canUseTool
 * @property {(request: object, opts: {signal: AbortSignal}) => Promise<any>} onElicitation
 * @property {(question: object) => Promise<Record<string, string> | null>} ask
 * @property {(input: object, toolUseId: string | undefined, opts: {signal: AbortSignal}) => Promise<any>} onPermissionDenied
 * @property {(input: object) => Promise<any>} onPreToolUse
 * @property {(requestId: string, body: object) => void} decide
 * @property {() => void} cancelAll
 * @property {() => void} forgetApprovals
 * @property {() => number} pendingCount
 * @property {() => string | null} oldestPending
 */

function setup() {
  /** @type {Record<string, any>[]} */
  const events = [];
  /** @type {{title: string, detail: string}[]} */
  const traced = [];
  const changes = { count: 0 };
  const clock = { now: 1_000 };
  const broker = /** @type {LooseBroker} */ (
    /** @type {unknown} */ (
      createPermissionBroker({
        emit: (event) => events.push(event),
        onChange: () => {
          changes.count += 1;
        },
        trace: (title, detail) => traced.push({ title, detail }),
        now: () => clock.now,
      })
    )
  );
  return { broker, events, changes, traced, clock };
}

/** @param {object} [extra] */
const toolOpts = (extra = {}) => ({
  signal: new AbortController().signal,
  toolUseID: 'tu-1',
  requestId: `sdk-${Math.random()}`,
  ...extra,
});

/** @param {Record<string, any>[]} events */
const requestIdOf = (events) =>
  events.find((event) => event.type === 'permission_request')?.requestId;

const ALLOW_ONCE = { decision: 'allow', scope: 'once' };
const SUGGESTIONS = [
  {
    type: 'addRules',
    behavior: 'allow',
    destination: 'projectSettings',
    rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
  },
  { type: 'setMode', mode: 'acceptEdits', destination: 'userSettings' },
];

test('allow once returns the exact result with the original input object', async () => {
  const { broker, events } = setup();
  const input = { command: 'echo hi' };
  const pending = broker.canUseTool('Bash', input, toolOpts());
  const requestId = requestIdOf(events);
  broker.decide(requestId, ALLOW_ONCE);
  const result = await pending;
  assert.equal(result.updatedInput, input);
  assert.deepEqual(result, {
    behavior: 'allow',
    updatedInput: input,
    decisionClassification: 'user_temporary',
  });
  assert.deepEqual(events.at(-1), {
    type: 'permission_resolved',
    requestId,
    decision: 'allow',
    scope: 'once',
  });
});

test('allow for session forces every destination to session', async () => {
  const { broker, events } = setup();
  const pending = broker.canUseTool(
    'Bash',
    { command: 'npm test' },
    toolOpts({ suggestions: SUGGESTIONS }),
  );
  const request = events[0];
  assert.equal(request.canAlwaysAllow, true);
  assert.equal(request.alwaysAllowLabel, 'Allow Bash(npm test:*)\nSet mode: acceptEdits');
  broker.decide(request.requestId, { decision: 'allow', scope: 'session' });
  const result = await pending;
  assert.equal(result.decisionClassification, 'user_permanent');
  assert.deepEqual(
    result.updatedPermissions.map(
      (/** @type {{destination: string}} */ update) => update.destination,
    ),
    ['session', 'session'],
  );
  assert.equal(SUGGESTIONS[0].destination, 'projectSettings');
});

test('suppressAlwaysAllowRule or no suggestions disables session scope', () => {
  const cases = {
    suppressed: toolOpts({ suggestions: SUGGESTIONS, suppressAlwaysAllowRule: true }),
    'no suggestions': toolOpts(),
    'empty suggestions': toolOpts({ suggestions: [] }),
  };
  for (const [name, opts] of Object.entries(cases)) {
    const { broker, events } = setup();
    void broker.canUseTool('Bash', {}, opts);
    assert.equal(events[0].canAlwaysAllow, false, name);
    assert.equal(events[0].alwaysAllowLabel, null, name);
    assert.throws(
      () => broker.decide(events[0].requestId, { decision: 'allow', scope: 'session' }),
      isDomainError('bad_request'),
      name,
    );
  }
});

test('deny uses the given message or a default', async () => {
  /** @type {Record<string, [object, string]>} */
  const cases = {
    'with feedback': [{ decision: 'deny', scope: 'once', message: ' use pnpm ' }, 'use pnpm'],
    'blank message': [
      { decision: 'deny', scope: 'once', message: '  ' },
      'The user denied this action.',
    ],
    'no message': [{ decision: 'deny', scope: 'once' }, 'The user denied this action.'],
  };
  for (const [name, [body, message]] of Object.entries(cases)) {
    const { broker, events } = setup();
    const pending = broker.canUseTool('Bash', {}, toolOpts());
    broker.decide(events[0].requestId, body);
    assert.deepEqual(
      await pending,
      { behavior: 'deny', message, decisionClassification: 'user_reject' },
      name,
    );
    assert.equal(events.at(-1)?.scope, null, name);
  }
});

test('question requests merge answers into updatedInput', async () => {
  const { broker, events } = setup();
  const input = {
    questions: [{ question: 'Which DB?', header: 'DB', options: [], multiSelect: false }],
  };
  const pending = broker.canUseTool(
    'AskUserQuestion',
    input,
    toolOpts({ suggestions: SUGGESTIONS }),
  );
  const request = events[0];
  assert.equal(request.kind, 'question');
  assert.equal(request.canAlwaysAllow, false);
  broker.decide(request.requestId, {
    decision: 'allow',
    scope: 'once',
    answers: { 'Which DB?': 'pg' },
  });
  const result = await pending;
  assert.deepEqual(result.updatedInput, { ...input, answers: { 'Which DB?': 'pg' } });
});

test('ask puts a question without a tool call, and answers it or gives up', async () => {
  const questions = [{ question: 'Pick one', options: [{ label: 'a' }], freeText: false }];
  const asked = { toolName: 'pi extension', title: 'A pi extension has a question', label: 'Pick' };
  const answered = setup();
  const pending = answered.broker.ask({ ...asked, questions });
  const [request] = answered.events;
  assert.deepEqual(
    [request.kind, request.toolName, request.title, request.input, request.canAlwaysAllow],
    ['question', 'pi extension', 'A pi extension has a question', { questions }, false],
  );
  assert.equal(answered.broker.oldestPending(), 'Pick');
  answered.broker.decide(request.requestId, { ...ALLOW_ONCE, answers: { 'Pick one': 'a' } });
  assert.deepEqual(await pending, { 'Pick one': 'a' });

  const skipped = setup();
  const skip = skipped.broker.ask({ ...asked, questions });
  skipped.broker.decide(requestIdOf(skipped.events), { decision: 'deny', scope: 'once' });
  assert.equal(await skip, null);

  const expired = setup();
  const controller = new AbortController();
  const expiring = expired.broker.ask({ ...asked, questions, signal: controller.signal });
  controller.abort();
  assert.equal(await expiring, null);
  assert.equal(expired.broker.pendingCount(), 0);
  assert.equal(expired.events.at(-1)?.decision, 'cancelled');

  const oversized = setup();
  const big = [{ question: 'x'.repeat(1_000_000), options: [] }];
  assert.equal(await oversized.broker.ask({ ...asked, questions: big }), null);
  assert.equal(oversized.events[0].type, 'notice');
});

test('question answers are validated against the request', () => {
  const input = { questions: [{ question: 'Which DB?' }] };
  const cases = {
    'answers missing': [ALLOW_ONCE],
    'unknown question': [{ ...ALLOW_ONCE, answers: { Other: 'x' } }],
  };
  for (const [name, [body]] of Object.entries(cases)) {
    const { broker, events } = setup();
    void broker.canUseTool('AskUserQuestion', input, toolOpts());
    assert.throws(() => broker.decide(events[0].requestId, body), /answers/, name);
  }
});

test('answers are rejected on non question requests and on denial', () => {
  const { broker, events } = setup();
  void broker.canUseTool('Bash', {}, toolOpts());
  assert.throws(
    () => broker.decide(events[0].requestId, { ...ALLOW_ONCE, answers: { a: 'b' } }),
    /answers/,
  );
  const second = setup();
  void second.broker.canUseTool('AskUserQuestion', { questions: [{ question: 'q' }] }, toolOpts());
  assert.throws(
    () =>
      second.broker.decide(second.events[0].requestId, {
        decision: 'deny',
        scope: 'once',
        answers: { q: 'a' },
      }),
    /answers/,
  );
});

test('question denial uses the declined default', async () => {
  const { broker, events } = setup();
  const pending = broker.canUseTool('AskUserQuestion', { questions: [] }, toolOpts());
  broker.decide(events[0].requestId, { decision: 'deny', scope: 'once' });
  assert.equal((await pending).message, 'The user declined to answer.');
});

test('plan requests have their own kind', () => {
  const { broker, events } = setup();
  void broker.canUseTool('ExitPlanMode', { plan: '# p' }, toolOpts({ suggestions: SUGGESTIONS }));
  assert.equal(events[0].kind, 'plan');
  assert.equal(events[0].canAlwaysAllow, true);
});

test('request metadata is carried over', () => {
  const { broker, events, changes } = setup();
  void broker.canUseTool(
    'Edit',
    { file_path: '/a' },
    toolOpts({
      title: 'Claude wants to edit a',
      displayName: 'Edit',
      description: 'd',
      decisionReason: 'r',
      blockedPath: '/a',
      agentID: 'agent-1',
      defaultToNo: true,
    }),
  );
  assert.deepEqual(
    {
      title: events[0].title,
      description: events[0].description,
      decisionReason: events[0].decisionReason,
      blockedPath: events[0].blockedPath,
      agentId: events[0].agentId,
      defaultToNo: events[0].defaultToNo,
      toolUseId: events[0].toolUseId,
    },
    {
      title: 'Claude wants to edit a',
      description: 'd',
      decisionReason: 'r',
      blockedPath: '/a',
      agentId: 'agent-1',
      defaultToNo: true,
      toolUseId: 'tu-1',
    },
  );
  assert.equal(changes.count, 1);
  assert.equal(broker.oldestPending(), 'Edit');
  assert.equal(broker.pendingCount(), 1);
});

test('the attention label is the tool name, never text that the model or the tool wrote', () => {
  const cases = {
    'no metadata': {},
    'title only': { title: 'Claude wants to run rm -rf /' },
    'display name only': { displayName: 'Delete everything' },
    both: { title: 'Claude wants to run rm -rf /', displayName: 'Delete everything' },
  };
  for (const [name, extra] of Object.entries(cases)) {
    const { broker } = setup();
    void broker.canUseTool('Bash', { command: 'ls' }, toolOpts(extra));
    assert.equal(broker.oldestPending(), 'Bash', name);
  }
});

test('an aborted signal cancels with an interrupt deny', async () => {
  const { broker, events } = setup();
  const controller = new AbortController();
  const pending = broker.canUseTool('Bash', {}, toolOpts({ signal: controller.signal }));
  controller.abort();
  assert.deepEqual(await pending, {
    behavior: 'deny',
    message: 'The user interrupted.',
    interrupt: true,
    decisionClassification: 'user_reject',
  });
  assert.deepEqual(events.at(-1), {
    type: 'permission_resolved',
    requestId: events[0].requestId,
    decision: 'cancelled',
    scope: null,
  });
  assert.equal(broker.pendingCount(), 0);
});

test('an already aborted signal cancels immediately', async () => {
  const { broker } = setup();
  const signal = AbortSignal.abort();
  assert.equal((await broker.canUseTool('Bash', {}, toolOpts({ signal }))).interrupt, true);
});

test('cancelAll resolves every pending request', async () => {
  const { broker } = setup();
  const pending = [
    broker.canUseTool('Bash', {}, toolOpts()),
    broker.canUseTool('Read', {}, toolOpts()),
  ];
  assert.equal(broker.pendingCount(), 2);
  broker.cancelAll();
  const results = await Promise.all(pending);
  assert.ok(results.every((result) => result.behavior === 'deny' && result.interrupt === true));
  assert.equal(broker.pendingCount(), 0);
  assert.equal(broker.oldestPending(), null);
});

test('a second decision is a 404', async () => {
  const { broker, events } = setup();
  const pending = broker.canUseTool('Bash', {}, toolOpts());
  broker.decide(events[0].requestId, ALLOW_ONCE);
  await pending;
  assert.throws(
    () => broker.decide(events[0].requestId, { decision: 'deny', scope: 'once' }),
    isDomainError('not_found'),
  );
  assert.throws(() => broker.decide('unknown', ALLOW_ONCE), isDomainError('not_found'));
});

test('a duplicate SDK requestId returns the same promise without a second request', async () => {
  const { broker, events } = setup();
  const opts = toolOpts({ requestId: 'sdk-fixed' });
  const first = broker.canUseTool('Bash', {}, opts);
  const second = broker.canUseTool('Bash', {}, opts);
  assert.equal(first, second);
  assert.equal(events.filter((event) => event.type === 'permission_request').length, 1);
  broker.decide(events[0].requestId, ALLOW_ONCE);
  await first;
  void broker.canUseTool('Bash', {}, opts);
  assert.equal(events.filter((event) => event.type === 'permission_request').length, 2);
});

test('canUseTool never resolves to null', async () => {
  const { broker, events } = setup();
  const allow = broker.canUseTool('Bash', {}, toolOpts());
  const deny = broker.canUseTool('Bash', {}, toolOpts());
  const cancelled = broker.canUseTool('Bash', {}, toolOpts());
  const ids = events.map((event) => event.requestId);
  broker.decide(ids[0], ALLOW_ONCE);
  broker.decide(ids[1], { decision: 'deny', scope: 'once' });
  broker.cancelAll();
  for (const result of await Promise.all([allow, deny, cancelled])) {
    assert.notEqual(result, null);
    assert.ok(['allow', 'deny'].includes(result.behavior));
  }
});

test('url elicitations can be accepted, declined or cancelled', async () => {
  /** @type {Record<string, [(broker: LooseBroker, requestId: string) => void, string]>} */
  const cases = {
    accept: [(broker, requestId) => broker.decide(requestId, ALLOW_ONCE), 'accept'],
    decline: [
      (broker, requestId) => broker.decide(requestId, { decision: 'deny', scope: 'once' }),
      'decline',
    ],
    cancel: [(broker) => broker.cancelAll(), 'cancel'],
  };
  for (const [name, [act, action]] of Object.entries(cases)) {
    const { broker, events } = setup();
    const pending = broker.onElicitation(
      { serverName: 'github', mode: 'url', url: 'https://github.com/login', message: 'Sign in' },
      { signal: new AbortController().signal },
    );
    const request = events[0];
    assert.equal(request.kind, 'link', name);
    assert.equal(request.toolName, 'github', name);
    assert.equal(request.url, 'https://github.com/login', name);
    assert.equal(request.message, 'Sign in', name);
    assert.equal(request.canAlwaysAllow, false, name);
    assert.equal(broker.oldestPending(), 'Sign in to github', name);
    act(broker, request.requestId);
    assert.deepEqual(await pending, { action }, name);
  }
});

test('form elicitations and unsafe urls are declined with a notice', async () => {
  const cases = {
    form: { serverName: 's', mode: 'form', message: 'm', requestedSchema: {} },
    'javascript url': { serverName: 's', mode: 'url', url: 'javascript:alert(1)', message: 'm' },
    'data url': { serverName: 's', mode: 'url', url: 'data:text/html,x', message: 'm' },
    'garbage url': { serverName: 's', mode: 'url', url: 'not a url', message: 'm' },
    'missing url': { serverName: 's', mode: 'url', message: 'm' },
    'url with credentials': {
      serverName: 's',
      mode: 'url',
      url: 'https://github.com@evil.example/login',
      message: 'm',
    },
  };
  for (const [name, request] of Object.entries(cases)) {
    const { broker, events } = setup();
    const result = await broker.onElicitation(request, { signal: new AbortController().signal });
    assert.deepEqual(result, { action: 'decline' }, name);
    assert.equal(events[0].type, 'notice', name);
    assert.equal(events[0].level, 'warn', name);
    assert.match(events[0].text, /^s asked for input pitwall can't show yet; declined\.$/, name);
    assert.equal(broker.pendingCount(), 0, name);
  }
});

/** @param {object} [extra] */
const deniedInput = (extra = {}) => ({
  hook_event_name: 'PermissionDenied',
  tool_name: 'Bash',
  tool_input: { command: 'make deploy', cwd: '/srv' },
  tool_use_id: 'tu-9',
  reason: 'Classifier unavailable',
  ...extra,
});

const RETRY = { hookSpecificOutput: { hookEventName: 'PermissionDenied', retry: true } };
const APPROVED = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'allow',
    permissionDecisionReason: 'Approved in pitwall after auto mode could not review the call',
  },
};
const hookOpts = () => ({ signal: new AbortController().signal });

test('only the known no-verdict wordings are put to the user, whole and as written', async () => {
  const cases = {
    'other reason': deniedInput({ reason: 'Denied by a rule' }),
    'other event': deniedInput({ hook_event_name: 'PostToolUse' }),
    'safety monitor, no verdict, do not retry': deniedInput({
      reason: 'Classifier request blocked by a safety monitor - no verdict, do not retry',
    }),
    'first stage verdict, transient error': deniedInput({
      reason:
        'Stage 2 classifier error - blocking based on stage 1 assessment (usually transient \u2014 retrying often succeeds)',
    }),
    'first stage verdict, wait before retrying': deniedInput({
      reason:
        'Stage 2 classifier error - blocking based on stage 1 assessment (the API told the classifier to wait 30s from now, so do not retry before then)',
    }),
    'circuit breaker': deniedInput({
      reason:
        'Auto mode unavailable \u2014 stopped after repeated responses with no safety verdict',
    }),
    'other case': deniedInput({ reason: 'classifier unavailable' }),
    'longer sentence': deniedInput({ reason: 'Classifier unavailable, so the call was denied' }),
    'quoted in a verdict': deniedInput({ reason: 'Blocked: the Classifier unavailable text' }),
    'trailing text': deniedInput({ reason: 'Classifier unavailable - blocking for safety. Done' }),
    'leading text': deniedInput({ reason: 'Note: Classifier unavailable' }),
  };
  for (const [name, input] of Object.entries(cases)) {
    const { broker, events } = setup();
    assert.deepEqual(await broker.onPermissionDenied(input, 'tu-9', hookOpts()), {}, name);
    assert.deepEqual(events, [], name);
    assert.equal(broker.pendingCount(), 0, name);
  }
});

test('both no-verdict wordings of Claude Code are put to the user', async () => {
  for (const reason of ['Classifier unavailable', 'Classifier unavailable - blocking for safety']) {
    const { broker, events } = setup();
    const pending = broker.onPermissionDenied(deniedInput({ reason }), 'tu-9', hookOpts());
    assert.equal(events[0].decisionReason, reason, reason);
    broker.decide(events[0].requestId, ALLOW_ONCE);
    assert.deepEqual(await pending, RETRY, reason);
  }
});

test('an unjudged denial names the subagent that made the call', async () => {
  const cases = {
    'main thread': { extra: {}, expected: null },
    subagent: { extra: { agent_id: 'agent-7' }, expected: 'agent-7' },
  };
  for (const [name, { extra, expected }] of Object.entries(cases)) {
    const { broker, events } = setup();
    void broker.onPermissionDenied(deniedInput(extra), 'tu-9', hookOpts());
    assert.equal(events[0].agentId, expected, name);
  }
});

test('an unjudged denial becomes a normal permission request', async () => {
  const { broker, events, traced } = setup();
  const pending = broker.onPermissionDenied(deniedInput(), 'tu-9', hookOpts());
  const [request] = events;
  assert.equal(request.type, 'permission_request');
  assert.equal(request.kind, 'tool');
  assert.equal(request.toolName, 'Bash');
  assert.equal(request.toolUseId, 'tu-9');
  assert.deepEqual(request.input, { command: 'make deploy', cwd: '/srv' });
  assert.equal(request.title, 'Auto mode could not review this call');
  assert.equal(request.decisionReason, 'Classifier unavailable');
  assert.equal(request.defaultToNo, true);
  assert.equal(request.canAlwaysAllow, false);
  assert.equal(broker.oldestPending(), 'Auto mode: Bash');
  broker.decide(request.requestId, ALLOW_ONCE);
  assert.deepEqual(await pending, RETRY);
  assert.deepEqual(traced, [
    { title: 'Bash', detail: 'asked the user' },
    { title: 'Bash', detail: 'allowed by user' },
  ]);
});

test('the outcome of an unjudged denial reaches Claude Code', async () => {
  /** @type {Record<string, [(broker: LooseBroker, requestId: string) => void, object]>} */
  const cases = {
    deny: [(broker, requestId) => broker.decide(requestId, { decision: 'deny' }), {}],
    cancelAll: [(broker) => broker.cancelAll(), {}],
  };
  for (const [name, [act, expected]] of Object.entries(cases)) {
    const { broker, events } = setup();
    const pending = broker.onPermissionDenied(deniedInput(), 'tu-9', hookOpts());
    act(broker, events[0].requestId);
    assert.deepEqual(await pending, expected, name);
    assert.equal(broker.pendingCount(), 0, name);
  }
});

test('an aborted hook cancels its request', async () => {
  const { broker, events } = setup();
  const controller = new AbortController();
  const pending = broker.onPermissionDenied(deniedInput(), 'tu-9', { signal: controller.signal });
  controller.abort();
  assert.deepEqual(await pending, {});
  assert.deepEqual(events.at(-1), {
    type: 'permission_resolved',
    requestId: events[0].requestId,
    decision: 'cancelled',
    scope: null,
  });
});

test('an oversized unjudged denial is never shown and stays denied', async () => {
  const { broker, events } = setup();
  const input = deniedInput({ tool_input: { command: 'x'.repeat(200_000) } });
  assert.deepEqual(await broker.onPermissionDenied(input, 'tu-9', hookOpts()), {});
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'notice');
  assert.equal(events[0].level, 'error');
});

/**
 * @param {{deniedExtra?: object, input?: unknown}} denied
 * @param {Record<string, unknown>} call extra fields of the PreToolUse input
 */
async function approvedThenCalled({ deniedExtra = {}, input }, call) {
  const ctx = setup();
  const pending = ctx.broker.onPermissionDenied(
    deniedInput({ ...deniedExtra, ...(input !== undefined && { tool_input: input }) }),
    'tu-9',
    hookOpts(),
  );
  ctx.broker.decide(ctx.events[0].requestId, ALLOW_ONCE);
  await pending;
  return { ...ctx, call: { hook_event_name: 'PreToolUse', tool_name: 'Bash', ...call } };
}

test('an approved call is let through once, for the same call only', async () => {
  const nested = { command: 'make deploy', options: { env: { A: '1', B: '2' }, tags: ['x', 'y'] } };
  /** @type {Record<string, {denied: {input?: unknown}, call: Record<string, unknown>, first: object}>} */
  const cases = {
    'same input': {
      denied: {},
      call: { tool_input: { command: 'make deploy', cwd: '/srv' } },
      first: APPROVED,
    },
    'other key order': {
      denied: {},
      call: { tool_input: { cwd: '/srv', command: 'make deploy' } },
      first: APPROVED,
    },
    'other input': {
      denied: {},
      call: { tool_input: { command: 'make deploy', cwd: '/tmp' } },
      first: {},
    },
    'nested keys in another order': {
      denied: { input: nested },
      call: {
        tool_input: {
          options: { tags: ['x', 'y'], env: { B: '2', A: '1' } },
          command: 'make deploy',
        },
      },
      first: APPROVED,
    },
    'array items in another order': {
      denied: { input: nested },
      call: {
        tool_input: {
          command: 'make deploy',
          options: { env: { A: '1', B: '2' }, tags: ['y', 'x'] },
        },
      },
      first: {},
    },
    'array with one more item': {
      denied: { input: nested },
      call: {
        tool_input: {
          command: 'make deploy',
          options: { env: { A: '1', B: '2' }, tags: ['x', 'y', 'z'] },
        },
      },
      first: {},
    },
    'other tool with the same input': {
      denied: {},
      call: { tool_name: 'Write', tool_input: { command: 'make deploy', cwd: '/srv' } },
      first: {},
    },
    'same call from a subagent': {
      denied: {},
      call: { agent_id: 'agent-7', tool_input: { command: 'make deploy', cwd: '/srv' } },
      first: {},
    },
  };
  for (const [name, { denied, call, first }] of Object.entries(cases)) {
    const ctx = await approvedThenCalled({ input: denied.input }, call);
    const withInput = { tool_input: deniedInput().tool_input, ...ctx.call };
    assert.deepEqual(await ctx.broker.onPreToolUse(withInput), first, name);
    assert.deepEqual(await ctx.broker.onPreToolUse(withInput), {}, name);
  }
});

test('an approval given for a subagent call is for that subagent only', async () => {
  const cases = {
    'same subagent': { agentId: 'agent-7', expected: APPROVED },
    'main thread': { agentId: undefined, expected: {} },
    'other subagent': { agentId: 'agent-8', expected: {} },
  };
  for (const [name, { agentId, expected }] of Object.entries(cases)) {
    const ctx = await approvedThenCalled(
      { deniedExtra: { agent_id: 'agent-7' } },
      { tool_input: deniedInput().tool_input, agent_id: agentId },
    );
    assert.deepEqual(await ctx.broker.onPreToolUse(ctx.call), expected, name);
  }
});

test('a call that does not match leaves the approval for the call that does', async () => {
  const ctx = await approvedThenCalled({}, { tool_input: deniedInput().tool_input });
  const other = { ...ctx.call, tool_input: { command: 'make clean' } };
  const sibling = { ...ctx.call, agent_id: 'agent-7' };
  assert.deepEqual(await ctx.broker.onPreToolUse(other), {});
  assert.deepEqual(await ctx.broker.onPreToolUse(sibling), {});
  assert.deepEqual(await ctx.broker.onPreToolUse(ctx.call), APPROVED);
});

test('approvals are independent of each other', async () => {
  const { broker, events } = setup();
  const inputs = [{ command: 'first' }, { command: 'second' }];
  for (const [index, toolInput] of inputs.entries()) {
    const pending = broker.onPermissionDenied(
      deniedInput({ tool_input: toolInput }),
      `tu-${index}`,
      hookOpts(),
    );
    broker.decide(
      events.filter((event) => event.type === 'permission_request')[index].requestId,
      ALLOW_ONCE,
    );
    await pending;
  }
  for (const toolInput of inputs.toReversed()) {
    const call = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: toolInput };
    assert.deepEqual(await broker.onPreToolUse(call), APPROVED);
  }
});

test('an approval expires and is dropped by cancelAll or a mode change', async () => {
  /** @type {Record<string, [(ctx: ReturnType<typeof setup>) => unknown, object]>} */
  const cases = {
    'within the ttl': [
      (/** @type {ReturnType<typeof setup>} */ ctx) => (ctx.clock.now += RETRY_APPROVAL_TTL_MS - 1),
      APPROVED,
    ],
    'after the ttl': [
      (/** @type {ReturnType<typeof setup>} */ ctx) => (ctx.clock.now += RETRY_APPROVAL_TTL_MS),
      {},
    ],
    'after cancelAll': [
      (/** @type {ReturnType<typeof setup>} */ ctx) => ctx.broker.cancelAll(),
      {},
    ],
    'after a mode change': [
      (/** @type {ReturnType<typeof setup>} */ ctx) => ctx.broker.forgetApprovals(),
      {},
    ],
  };
  for (const [name, [act, expected]] of Object.entries(cases)) {
    const ctx = setup();
    const pending = ctx.broker.onPermissionDenied(deniedInput(), 'tu-9', hookOpts());
    ctx.broker.decide(ctx.events[0].requestId, ALLOW_ONCE);
    await pending;
    act(ctx);
    const call = {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: deniedInput().tool_input,
    };
    assert.deepEqual(await ctx.broker.onPreToolUse(call), expected, name);
  }
});

test('PreToolUse answers at once while nothing is approved, without reading the input', async () => {
  const { broker } = setup();
  /** @type {Record<string, unknown>} */
  const cyclic = {};
  cyclic.self = cyclic;
  assert.deepEqual(
    await broker.onPreToolUse({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: cyclic,
    }),
    {},
  );
});

test('PreToolUse ignores other events and unapproved calls', async () => {
  const { broker } = setup();
  assert.deepEqual(await broker.onPreToolUse({ hook_event_name: 'PostToolUse' }), {});
  assert.deepEqual(
    await broker.onPreToolUse({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }),
    {},
  );
});

test('decisions and cancellations are traced', async () => {
  /** @type {Record<string, [(broker: LooseBroker, requestId: string) => void, string]>} */
  const cases = {
    allow: [
      (/** @type {LooseBroker} */ broker, /** @type {string} */ requestId) =>
        broker.decide(requestId, ALLOW_ONCE),
      'allowed by user',
    ],
    deny: [
      (/** @type {LooseBroker} */ broker, /** @type {string} */ requestId) =>
        broker.decide(requestId, { decision: 'deny', scope: 'once' }),
      'denied by user',
    ],
    cancel: [(/** @type {LooseBroker} */ broker) => broker.cancelAll(), 'cancelled'],
  };
  for (const [name, [act, detail]] of Object.entries(cases)) {
    const { broker, events, traced } = setup();
    const pending = broker.canUseTool('Bash', { command: 'ls' }, toolOpts());
    act(broker, events[0].requestId);
    await pending;
    assert.deepEqual(
      traced,
      [
        { title: 'Bash', detail: 'asked the user' },
        { title: 'Bash', detail },
      ],
      name,
    );
  }
});

test('a retry approval matches a call that has no input', async () => {
  const { broker, events } = setup();
  const { tool_input: _input, ...bare } = deniedInput();
  const pending = broker.onPermissionDenied(bare, 'tu-9', hookOpts());
  broker.decide(events[0].requestId, ALLOW_ONCE);
  await pending;
  const hook = { hook_event_name: 'PreToolUse', tool_name: 'Bash' };
  assert.equal((await broker.onPreToolUse(hook)).hookSpecificOutput?.permissionDecision, 'allow');
});
