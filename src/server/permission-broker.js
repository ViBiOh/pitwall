import { randomUUID } from 'node:crypto';
import { RETRY_APPROVAL_TTL_MS } from './constants.js';
import { createPermissionApprovals } from './permission-approvals.js';
import { DomainError } from './errors.js';
import { clampStrings } from './event-log.js';

/** @typedef {import('../protocol.js').PermissionRequest} PermissionRequest */
/** @typedef {import('./event-log.js').EventInput} EventInput */
/** @typedef {import('../protocol.js').DecisionBody} DecisionBody */
/** @typedef {DecisionBody & {scope: 'once' | 'session'}} Decision */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').PermissionUpdate} PermissionUpdate */
/** @typedef {Awaited<ReturnType<import('./sdk.js').OnElicitation>>} ElicitationOutcome */
/** @typedef {Record<string, string> | null} Answers  the answers to a question of `ask`, null when it got none */
/** @typedef {import('./sdk.js').PermissionResult | ElicitationOutcome | import('./sdk.js').HookJSONOutput | Answers} Outcome  what the asker gets back for a request put to the user */
/**
 * @template [Result=Outcome]
 * @typedef {object} Entry
 * @property {PermissionRequest} request
 * @property {string} label
 * @property {Record<string, unknown>} input
 * @property {PermissionUpdate[]} suggestions
 * @property {string | null} sdkId
 * @property {Promise<Result>} promise
 * @property {(result: Result) => void} resolve
 * @property {() => void} detach
 * @property {{allow: (body: Decision, entry: Entry<Result>) => Result, deny: (message: string) => Result, cancel: () => Result}} outcomes
 */

/** @type {Map<string, import('../protocol.js').PermissionRequest['kind']>} */
const KINDS = new Map([
  ['AskUserQuestion', 'question'],
  ['ExitPlanMode', 'plan'],
]);

const TRACE_OUTCOMES = { allow: 'allowed by user', deny: 'denied by user', cancelled: 'cancelled' };

// Claude Code's own wordings for a call that auto mode could not judge, matched whole. The hook
// input has no structured flag, so any other denial (a safety monitor block, a first stage verdict) stays denied.
const UNJUDGED_REASONS = new Set([
  'Classifier unavailable',
  'Classifier unavailable - blocking for safety',
]);

/** @type {import('./sdk.js').HookJSONOutput} */
const RETRY_ALLOWED = { hookSpecificOutput: { hookEventName: 'PermissionDenied', retry: true } };

/** @type {import('./sdk.js').HookJSONOutput} */
const PRE_APPROVED = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'allow',
    permissionDecisionReason: 'Approved in pitwall after auto mode could not review the call',
  },
};

/** @param {Partial<PermissionRequest>} fields @returns {PermissionRequest} */
const buildRequest = (fields) => ({
  requestId: randomUUID(),
  kind: 'tool',
  toolUseId: null,
  toolName: '',
  input: {},
  title: null,
  displayName: null,
  description: null,
  decisionReason: null,
  blockedPath: null,
  agentId: null,
  canAlwaysAllow: false,
  alwaysAllowLabel: null,
  defaultToNo: false,
  url: null,
  message: null,
  ...fields,
});

/** @returns {import('./sdk.js').PermissionResult} */
const oversizedTool = () => ({
  behavior: 'deny',
  message: 'The request was too large for the user to review in pitwall, so it was denied.',
  decisionClassification: 'user_reject',
});

/**
 * A request the browser cannot show in full is never put to the user: approving a truncated
 * copy would approve something unseen.
 * @template Result
 * @param {string} what
 * @param {(event: EventInput) => void} emit
 * @param {Result} result
 * @returns {Result}
 */
function declineOversized(what, emit, result) {
  emit({
    type: 'notice',
    level: 'error',
    text: `${what} denied: input too large to review in the browser`,
  });
  return result;
}

/** @returns {import('./sdk.js').PermissionResult} */
const cancelledTool = () => ({
  behavior: 'deny',
  message: 'The user interrupted.',
  interrupt: true,
  decisionClassification: 'user_reject',
});

/** @param {string} word */
const capitalize = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/** @param {PermissionUpdate} update @returns {string[]} */
function describeUpdate(update) {
  switch (update.type) {
    case 'addRules':
      return update.rules.map(
        (rule) =>
          `${capitalize(update.behavior)} ${rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName}`,
      );
    case 'setMode':
      return [`Set mode: ${update.mode}`];
    case 'addDirectories':
      return update.directories.map((/** @type {string} */ dir) => `Add directory: ${dir}`);
    default:
      return [update.type];
  }
}

/** @param {PermissionUpdate[]} suggestions */
const describeSuggestions = (suggestions) => suggestions.flatMap(describeUpdate).join('\n');

/**
 * @param {Entry} entry
 * @param {Decision} body
 */
function assertDecisionFits(entry, body) {
  const { request } = entry;
  if (body.scope === 'session' && !request.canAlwaysAllow) {
    throw new DomainError('bad_request', '"scope" session is not available for this request');
  }
  const needsAnswers = request.kind === 'question' && body.decision === 'allow';
  if (!needsAnswers) {
    if (body.answers !== undefined) {
      throw new DomainError('bad_request', '"answers" is only allowed when answering a question');
    }
    return;
  }
  if (body.answers === undefined) {
    throw new DomainError('bad_request', '"answers" is required for a question');
  }
  const questions = Array.isArray(entry.input.questions) ? entry.input.questions : [];
  const known = new Set(questions.map((/** @type {{question: string}} */ item) => item.question));
  for (const question of Object.keys(body.answers)) {
    if (!known.has(question)) {
      throw new DomainError('bad_request', '"answers" has a key that is not a question');
    }
  }
}

/**
 * @param {object} hooks
 * @param {(event: EventInput) => void} hooks.emit
 * @param {() => void} hooks.onChange
 * @param {(title: string, detail: string) => void} hooks.trace
 * @param {() => number} hooks.now
 */
export function createPermissionBroker({ emit, onChange, trace, now }) {
  /** @type {Map<string, Entry>} */
  const entries = new Map();
  /** @type {Map<string, Entry<import('./sdk.js').PermissionResult>>} sdk request id to its entry, for tool requests only */
  const bySdkId = new Map();
  const approvals = createPermissionApprovals({ now, ttlMs: RETRY_APPROVAL_TTL_MS });

  /**
   * @param {Entry} entry
   * @param {Outcome} result
   * @param {'allow' | 'deny' | 'cancelled'} decision
   * @param {'once' | 'session' | null} scope
   */
  function settle(entry, result, decision, scope) {
    const { requestId } = entry.request;
    entries.delete(requestId);
    if (entry.sdkId) {
      bySdkId.delete(entry.sdkId);
    }
    entry.detach();
    entry.resolve(result);
    trace(entry.request.toolName, TRACE_OUTCOMES[decision]);
    emit({ type: 'permission_resolved', requestId, decision, scope });
    onChange();
  }

  /** @param {string} requestId */
  function cancel(requestId) {
    const entry = entries.get(requestId);
    if (entry) {
      settle(entry, entry.outcomes.cancel(), 'cancelled', null);
    }
  }

  /**
   * @template Result
   * @param {Omit<Entry<Result>, 'promise' | 'resolve' | 'detach' | 'suggestions' | 'sdkId'> & {suggestions?: PermissionUpdate[], sdkId?: string | null, signal?: AbortSignal}} init
   * @returns {Promise<Result>}
   */
  function open({ signal, suggestions = [], sdkId = null, ...init }) {
    const { requestId } = init.request;
    const onAbort = () => cancel(requestId);
    /** @type {(result: Result) => void} */
    let resolve = () => {};
    const promise = new Promise((done) => {
      resolve = done;
    });
    const entry = {
      ...init,
      suggestions,
      sdkId,
      promise,
      resolve,
      detach: () => signal?.removeEventListener('abort', onAbort),
    };
    entries.set(requestId, /** @type {Entry} */ (/** @type {unknown} */ (entry)));
    if (entry.sdkId) {
      bySdkId.set(
        entry.sdkId,
        /** @type {Entry<import('./sdk.js').PermissionResult>} */ (/** @type {unknown} */ (entry)),
      );
    }
    trace(init.request.toolName, 'asked the user');
    emit({ type: 'permission_request', ...init.request });
    onChange();
    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener('abort', onAbort, { once: true });
    }
    return promise;
  }

  /**
   * A request the browser cannot show in full is declined, else put to the user.
   * @template Result
   * @param {string} what
   * @param {Result} declined
   * @param {Parameters<typeof open<Result>>[0]} init
   * @returns {Promise<Result>}
   */
  function openOrDecline(what, declined, init) {
    if (clampStrings(init.request).truncated) {
      return Promise.resolve(declineOversized(what, emit, declined));
    }
    return open(init);
  }

  /** @type {import('./sdk.js').CanUseTool} */
  function canUseTool(toolName, input, opts) {
    const existing = bySdkId.get(opts.requestId);
    if (existing) {
      return existing.promise;
    }
    const kind = KINDS.get(toolName) ?? 'tool';
    const suggestions = opts.suggestions ?? [];
    const canAlwaysAllow =
      suggestions.length > 0 && !opts.suppressAlwaysAllowRule && kind !== 'question';
    const request = buildRequest({
      kind,
      toolUseId: opts.toolUseID ?? null,
      toolName,
      input,
      title: opts.title ?? null,
      displayName: opts.displayName ?? null,
      description: opts.description ?? null,
      decisionReason: opts.decisionReason ?? null,
      blockedPath: opts.blockedPath ?? null,
      agentId: opts.agentID ?? null,
      canAlwaysAllow,
      alwaysAllowLabel: canAlwaysAllow ? describeSuggestions(suggestions) : null,
      defaultToNo: !!opts.defaultToNo,
    });
    return openOrDecline(`${toolName} request`, oversizedTool(), {
      request,
      label: toolName,
      input,
      suggestions,
      sdkId: opts.requestId,
      signal: opts.signal,
      outcomes: {
        allow: (body, entry) => ({
          behavior: 'allow',
          updatedInput: kind === 'question' ? { ...input, answers: body.answers } : input,
          ...(body.scope === 'session' && {
            updatedPermissions: entry.suggestions.map((update) => ({
              ...update,
              destination: 'session',
            })),
          }),
          decisionClassification: body.scope === 'session' ? 'user_permanent' : 'user_temporary',
        }),
        deny: (message) => ({
          behavior: 'deny',
          message:
            message.trim() ||
            (kind === 'question' ? 'The user declined to answer.' : 'The user denied this action.'),
          decisionClassification: 'user_reject',
        }),
        cancel: cancelledTool,
      },
    });
  }

  /** @type {import('./sdk.js').OnElicitation} */
  async function onElicitation(req, { signal }) {
    const url = req.mode === 'url' ? parseWebUrl(req.url) : null;
    if (!url) {
      emit({
        type: 'notice',
        level: 'warn',
        text: `${req.serverName} asked for input pitwall can't show yet; declined.`,
      });
      return { action: 'decline' };
    }
    const request = buildRequest({
      kind: 'link',
      toolName: req.serverName,
      url: url.href,
      message: req.message,
    });
    return openOrDecline(
      `${req.serverName} sign-in`,
      /** @type {ElicitationOutcome} */ ({ action: 'decline' }),
      {
        request,
        label: `Sign in to ${req.serverName}`,
        input: {},
        signal,
        outcomes: {
          allow: () => ({ action: 'accept' }),
          deny: () => ({ action: 'decline' }),
          cancel: () => ({ action: 'cancel' }),
        },
      },
    );
  }

  /** @type {import('./sdk.js').HookCallback} */
  async function onPermissionDenied(input, _toolUseId, { signal }) {
    if (input.hook_event_name !== 'PermissionDenied' || !UNJUDGED_REASONS.has(input.reason)) {
      return {};
    }
    const toolInput = /** @type {Record<string, unknown>} */ (input.tool_input ?? {});
    const request = buildRequest({
      toolUseId: input.tool_use_id,
      toolName: input.tool_name,
      input: toolInput,
      title: 'Auto mode could not review this call',
      description: `Claude Code gave no verdict on ${input.tool_name} and denied it. If you allow it, Claude is told it may retry.`,
      decisionReason: input.reason,
      agentId: input.agent_id ?? null,
      defaultToNo: true,
    });
    return openOrDecline(
      `${input.tool_name} request`,
      {},
      {
        request,
        label: `Auto mode: ${input.tool_name}`,
        input: toolInput,
        signal,
        outcomes: {
          allow: () => {
            approvals.grant(input.tool_name, toolInput, input.agent_id);
            return RETRY_ALLOWED;
          },
          deny: () => ({}),
          cancel: () => ({}),
        },
      },
    );
  }

  /**
   * A question from a harness that has no tool call to carry it, such as a dialog of a pi
   * extension. The signal takes the card away when the asker stops waiting.
   * @param {{toolName: string, title: string, label: string, questions: Record<string, unknown>[], signal?: AbortSignal}} question
   * @returns {Promise<Answers>}
   */
  function ask({ toolName, title, label, questions, signal }) {
    const input = { questions };
    const request = buildRequest({ kind: 'question', toolName, title, input });
    return openOrDecline(`${label} question`, /** @type {Answers} */ (null), {
      request,
      label,
      input,
      signal,
      outcomes: {
        allow: (body) => body.answers ?? null,
        deny: () => null,
        cancel: () => null,
      },
    });
  }

  /** @type {import('./sdk.js').HookCallback} */
  async function onPreToolUse(input) {
    if (input.hook_event_name !== 'PreToolUse') {
      return {};
    }
    return approvals.consume(input.tool_name, input.tool_input, input.agent_id) ? PRE_APPROVED : {};
  }

  return {
    canUseTool,
    onElicitation,
    ask,
    onPermissionDenied,
    onPreToolUse,

    /**
     * @param {string} requestId
     * @param {Decision} body
     */
    decide(requestId, body) {
      const entry = entries.get(requestId);
      if (!entry) {
        throw new DomainError('not_found', 'No such pending request');
      }
      assertDecisionFits(entry, body);
      if (body.decision === 'allow') {
        settle(entry, entry.outcomes.allow(body, entry), 'allow', body.scope);
      } else {
        settle(entry, entry.outcomes.deny(body.message ?? ''), 'deny', null);
      }
    },

    forgetApprovals: approvals.clear,

    cancelAll() {
      approvals.clear();
      for (const requestId of [...entries.keys()]) {
        cancel(requestId);
      }
    },

    pendingCount: () => entries.size,

    oldestPending() {
      const [oldest] = entries.values();
      return oldest?.label ?? null;
    },
  };
}

/**
 * @param {string | undefined} raw
 * @returns {URL | null}
 */
function parseWebUrl(raw) {
  try {
    const url = new URL(raw ?? '');
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}
