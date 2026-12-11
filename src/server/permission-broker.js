import { randomUUID } from 'node:crypto';
import { RETRY_APPROVAL_TTL_MS } from './constants.js';
import { DomainError } from './errors.js';
import { clampStrings } from './event-log.js';

/** @typedef {import('../protocol.js').PermissionRequest} PermissionRequest */
/** @typedef {import('./event-log.js').EventInput} EventInput */
/** @typedef {import('../protocol.js').DecisionBody} DecisionBody */
/** @typedef {DecisionBody & {scope: 'once' | 'session'}} Decision */
/**
 * @typedef {object} Entry
 * @property {PermissionRequest} request
 * @property {string} label
 * @property {Record<string, unknown>} input
 * @property {any[]} suggestions
 * @property {string | null} sdkId
 * @property {Promise<any>} promise
 * @property {(result: any) => void} resolve
 * @property {() => void} detach
 * @property {{allow: (body: Decision, entry: Entry) => any, deny: (message: string) => any, cancel: () => any}} outcomes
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

/**
 * An approval is for one exact call of one agent: key order inside objects does not matter, the
 * order of array items does.
 * @param {string} toolName
 * @param {unknown} input
 * @param {string | undefined} agentId
 */
const fingerprint = (toolName, input, agentId) =>
  `${agentId ?? ''}\0${toolName}\0${JSON.stringify(input ?? {}, (_key, value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  )}`;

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

const cancelledTool = () => ({
  behavior: 'deny',
  message: 'The user interrupted.',
  interrupt: true,
  decisionClassification: 'user_reject',
});

/** @param {string} word */
const capitalize = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/** @param {any} update @returns {string[]} */
function describeUpdate(update) {
  switch (update.type) {
    case 'addRules':
      return update.rules.map(
        (/** @type {any} */ rule) =>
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

/** @param {any[]} suggestions */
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
  /** @type {Map<string, Entry>} */
  const bySdkId = new Map();
  /** @type {Map<string, number>} fingerprint of an approved call to the time the approval expires */
  const approvals = new Map();

  function sweepExpiredApprovals() {
    for (const [key, expiresAt] of approvals) {
      if (expiresAt <= now()) {
        approvals.delete(key);
      }
    }
  }

  /**
   * @param {Entry} entry
   * @param {any} result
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
   * @param {Omit<Entry, 'promise' | 'resolve' | 'detach'> & {signal?: AbortSignal}} init
   * @returns {Promise<any>}
   */
  function open({ signal, ...init }) {
    const { requestId } = init.request;
    const onAbort = () => cancel(requestId);
    /** @type {(result: any) => void} */
    let resolve = () => {};
    const promise = new Promise((done) => {
      resolve = done;
    });
    const entry = {
      ...init,
      promise,
      resolve,
      detach: () => signal?.removeEventListener('abort', onAbort),
    };
    entries.set(requestId, entry);
    if (entry.sdkId) {
      bySdkId.set(entry.sdkId, entry);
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
    if (clampStrings(request).truncated) {
      return Promise.resolve(declineOversized(`${toolName} request`, emit, oversizedTool()));
    }
    return open({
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
    if (clampStrings(request).truncated) {
      return declineOversized(`${req.serverName} sign-in`, emit, { action: 'decline' });
    }
    return open({
      request,
      label: `Sign in to ${req.serverName}`,
      input: {},
      suggestions: [],
      sdkId: null,
      signal,
      outcomes: {
        allow: () => ({ action: 'accept' }),
        deny: () => ({ action: 'decline' }),
        cancel: () => ({ action: 'cancel' }),
      },
    });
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
    if (clampStrings(request).truncated) {
      return declineOversized(`${input.tool_name} request`, emit, {});
    }
    return open({
      request,
      label: `Auto mode: ${input.tool_name}`,
      input: toolInput,
      suggestions: [],
      sdkId: null,
      signal,
      outcomes: {
        allow: () => {
          sweepExpiredApprovals();
          approvals.set(
            fingerprint(input.tool_name, toolInput, input.agent_id),
            now() + RETRY_APPROVAL_TTL_MS,
          );
          return RETRY_ALLOWED;
        },
        deny: () => ({}),
        cancel: () => ({}),
      },
    });
  }

  /** @type {import('./sdk.js').HookCallback} */
  async function onPreToolUse(input) {
    if (input.hook_event_name !== 'PreToolUse' || approvals.size === 0) {
      return {};
    }
    const key = fingerprint(input.tool_name, input.tool_input, input.agent_id);
    const expiresAt = approvals.get(key);
    approvals.delete(key);
    return expiresAt !== undefined && expiresAt > now() ? PRE_APPROVED : {};
  }

  return {
    canUseTool,
    onElicitation,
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

    forgetApprovals: () => approvals.clear(),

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
