import {
  APPROVAL_GUARD_MS,
  IME_KEY_CODE,
  MAX_ANSWER_CHARS,
  MAX_FEEDBACK_CHARS,
  MIN_VISIBLE_RATIO,
} from '../constants.js';
import { revealInvisible, safeHref } from '../lib/format.js';
import { openCwd } from '../lib/selectors.js';
import { describeTool } from '../lib/tool-summary.js';
import { isEditable, make, reconcile } from './dom.js';
import { renderMd } from './md.js';
import { ALLOW_KEYS, ALT } from './platform.js';
import { detailView, flagViews } from './tool-card.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../lib/transcript.js').PermissionEntry} PermissionEntry */
/** @typedef {import('../../../protocol.js').PermissionRequest} PermissionRequest */
/** @typedef {import('../../../protocol.js').DecisionBody} DecisionBody */
/** @typedef {'allow'|'allowSession'|'deny'} DecisionAction */
/**
 * @typedef {object} CardDeps
 * @property {string} cwd
 * @property {boolean} truncated the server cut the request short
 * @property {() => boolean} isGuarded true while the card list has just changed
 * @property {(requestId: string, body: DecisionBody) => Promise<boolean>} decide resolves true when accepted
 */

/** @type {Record<PermissionRequest['kind'], string>} */
const DENY_LABELS = { tool: 'Deny', question: 'Deny', plan: 'Keep planning', link: 'Decline' };
let questionCounter = 0;

/**
 * @param {string} keys
 * @returns {HTMLElement}
 */
function hint(keys) {
  return make('span', { class: 'kbd', 'aria-hidden': 'true' }, keys);
}

/**
 * @param {AppState} state
 * @returns {PermissionEntry[]}
 */
function pendingEntries(state) {
  if (state.route.view !== 'session') {
    return [];
  }
  const transcript = state.live[state.route.id];
  return transcript ? transcript.pending.map((requestId) => transcript.permissions[requestId]) : [];
}

/**
 * @param {PermissionRequest} request
 * @returns {string[]}
 */
function rulesOf(request) {
  return request.canAlwaysAllow && request.alwaysAllowLabel
    ? request.alwaysAllowLabel.split('\n').filter((line) => line !== '')
    : [];
}

/**
 * @param {string} label
 * @param {DecisionAction} action
 * @param {string} variant
 * @param {string|null} [shortcut]
 * @param {string[]} [rules]
 * @returns {HTMLButtonElement}
 */
function actionButton(label, action, variant, shortcut = null, rules = []) {
  return /** @type {HTMLButtonElement} */ (
    make(
      'button',
      { type: 'button', class: variant, 'data-action': action },
      make('span', { class: 'btn-label' }, label),
      shortcut ? hint(shortcut) : null,
      rules.length > 0
        ? make(
            'span',
            { class: 'btn-sub' },
            rules.map((rule) => make('span', { class: 'btn-rule' }, revealInvisible(rule))),
          )
        : null,
    )
  );
}

/**
 * @typedef {object} CardParts what each kind of request fills in
 * @property {PermissionRequest} request
 * @property {HTMLElement} body
 * @property {HTMLElement} actions
 * @property {HTMLElement} feedback
 * @property {HTMLButtonElement} deny
 * @property {HTMLButtonElement[]} approvals buttons that grant the request, disabled when it is too large to review
 * @property {{blocked: boolean}} review
 * @property {string[]} rules
 * @property {import('../lib/tool-summary.js').ToolDescription|null} tool
 * @property {(decision: DecisionBody, afterStart?: () => void) => Promise<void>} submit
 * @property {(build: () => DecisionBody|null) => () => void} allowHandler
 */

/**
 * @param {CardParts} parts
 */
function addFeedbackField({ actions, feedback, submit }) {
  const reveal = make('button', { type: 'button', class: 'link-button' }, 'Deny with feedback…');
  const input = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'text',
      placeholder: 'Tell Claude what to do instead',
      'aria-label': 'Feedback for Claude',
      maxlength: MAX_FEEDBACK_CHARS,
      autocomplete: 'off',
    })
  );
  input.addEventListener('keydown', (event) => {
    if (
      event.key === 'Enter' &&
      !event.repeat &&
      !event.isComposing &&
      event.keyCode !== IME_KEY_CODE
    ) {
      event.preventDefault();
      const message = input.value.trim();
      submit(message === '' ? { decision: 'deny' } : { decision: 'deny', message });
    }
  });
  reveal.addEventListener('click', () => {
    feedback.hidden = false;
    input.focus();
  });
  feedback.append(input);
  actions.append(reveal);
}

/**
 * @param {CardParts} parts
 */
function addToolOrPlan(parts) {
  const { request, body, actions, deny, approvals, review, rules, tool, allowHandler } = parts;
  if (tool) {
    const view = detailView(tool, null);
    body.append(...view.nodes);
    review.blocked ||= !view.complete;
  } else {
    body.append(renderMd(typeof request.input.plan === 'string' ? request.input.plan : ''));
  }
  const quick = !request.defaultToNo && !review.blocked;
  const allow = actionButton(
    request.kind === 'plan' ? 'Approve plan' : 'Allow once',
    'allow',
    'primary',
    quick ? ALLOW_KEYS : null,
  );
  allow.addEventListener(
    'click',
    allowHandler(() => ({ decision: 'allow' })),
  );
  approvals.push(allow);
  actions.append(deny, allow);
  if (rules.length > 0) {
    const always = actionButton(
      request.kind === 'plan' ? 'Approve and always allow' : 'Always allow for this session',
      'allowSession',
      'secondary',
      quick && rules.length === 1 ? `${ALT}S` : null,
      rules,
    );
    always.addEventListener(
      'click',
      allowHandler(() => ({ decision: 'allow', scope: 'session' })),
    );
    approvals.push(always);
    actions.append(always);
  }
  if (request.kind === 'tool') {
    addFeedbackField(parts);
  }
}

/**
 * @param {CardParts} parts
 */
function addLink({ request, body, actions, deny, submit }) {
  body.append(
    make('p', null, revealInvisible(request.message ?? '')),
    make('code', { class: 'tool-path' }, revealInvisible(request.url ?? '')),
  );
  const open = actionButton(
    'Open sign-in page',
    'allow',
    'primary',
    request.defaultToNo ? null : ALLOW_KEYS,
  );
  open.addEventListener('click', () => {
    const href = request.url ? safeHref(request.url) : null;
    if (href !== null) {
      submit({ decision: 'allow' }, () => window.open(href, '_blank', 'noopener,noreferrer'));
    }
  });
  actions.append(deny, open);
}

/**
 * @param {CardParts} parts
 */
function addQuestions({ request, body, actions, deny, approvals, review, allowHandler }) {
  const questions = Array.isArray(request.input.questions) ? request.input.questions : [];
  const collectors = questions.map((question) => buildQuestion(question, () => refresh()));
  for (const collector of collectors) {
    body.append(collector.element);
  }
  const submitButton = actionButton(
    'Submit answers',
    'allow',
    'primary',
    request.defaultToNo || review.blocked ? null : ALLOW_KEYS,
  );
  const refresh = () => {
    submitButton.disabled =
      review.blocked || collectors.some((collector) => collector.answer() === null);
  };
  refresh();
  submitButton.addEventListener(
    'click',
    allowHandler(() => {
      /** @type {Record<string, string>} */
      const answers = {};
      for (const collector of collectors) {
        const value = collector.answer();
        if (value === null) {
          return null;
        }
        answers[collector.question] = value;
      }
      return { decision: 'allow', answers };
    }),
  );
  approvals.push(submitButton);
  deny.querySelector('.btn-label')?.replaceChildren('Skip');
  actions.append(deny, submitButton);
}

/**
 * @param {PermissionRequest} request
 * @param {CardDeps} deps
 * @returns {HTMLElement}
 */
function buildCard(request, deps) {
  const titleId = `perm-title-${request.requestId}`;
  const name = revealInvisible(request.displayName ?? request.toolName);
  /** @type {Record<PermissionRequest['kind'], string>} */
  const fallbackTitles = {
    tool: `Claude wants to use ${name}`,
    question: 'Claude has a question',
    plan: 'Claude proposes a plan',
    link: `${name} needs you to sign in`,
  };
  const title = revealInvisible(request.title ?? fallbackTitles[request.kind]);
  const rules = rulesOf(request);

  const body = make('div', { class: 'perm-body' });
  const actions = make('div', { class: 'perm-actions' });
  const feedback = make('div', { class: 'perm-feedback', hidden: true });
  const error = make('p', { class: 'perm-error', role: 'alert', hidden: true });
  const warning = make('p', { class: 'perm-warning', role: 'alert', hidden: true });
  const announce = make('p', { class: 'sr-only', role: 'status' });
  const tool =
    request.kind === 'tool' ? describeTool(request.toolName, request.input, deps.cwd) : null;
  const card = make(
    'section',
    {
      class: `perm-card perm-${request.kind}`,
      role: 'group',
      'aria-labelledby': titleId,
      'data-request-id': request.requestId,
    },
    make('h3', { id: titleId }, title),
    request.agentId ? make('span', { class: 'chip' }, 'Subagent') : null,
    request.description ? make('p', null, revealInvisible(request.description)) : null,
    request.decisionReason
      ? make('p', { class: 'muted' }, revealInvisible(request.decisionReason))
      : null,
    request.blockedPath
      ? make(
          'p',
          { class: 'muted' },
          'Path: ',
          make('code', null, revealInvisible(request.blockedPath)),
        )
      : null,
    warning,
    announce,
    tool ? make('div', { class: 'perm-flags' }, flagViews(tool.flags)) : null,
    body,
    error,
    actions,
    feedback,
  );

  const review = { blocked: deps.truncated };
  /** @type {HTMLButtonElement[]} */
  const approvals = [];
  let submitting = false;

  /**
   * @param {DecisionBody} decision
   * @param {() => void} [afterStart] runs in the same tick as the click, once the decision request is on its way
   */
  async function submit(decision, afterStart) {
    if (submitting || deps.isGuarded()) {
      return;
    }
    submitting = true;
    const buttons = [...card.querySelectorAll('button')];
    const inputs = [...card.querySelectorAll('input')];
    const focused = inputs.find((input) => input === document.activeElement);
    for (const control of [...buttons, ...inputs]) {
      control.disabled = true;
    }
    error.hidden = true;
    const pending = deps.decide(request.requestId, decision);
    afterStart?.();
    const accepted = await pending;
    if (!accepted) {
      submitting = false;
      for (const button of buttons) {
        button.disabled = review.blocked && approvals.includes(button);
      }
      for (const input of inputs) {
        input.disabled = false;
      }
      focused?.focus();
      error.textContent = 'That did not go through. Try again.';
      error.hidden = false;
    }
  }

  const deny = actionButton(DENY_LABELS[request.kind], 'deny', 'secondary', `${ALT}D`);
  deny.addEventListener('click', () => submit({ decision: 'deny' }));

  /** @param {() => DecisionBody|null} build */
  const allowHandler = (build) => () => {
    const decision = build();
    if (decision) {
      submit(decision);
    }
  };

  /** @type {CardParts} */
  const parts = {
    request,
    body,
    actions,
    feedback,
    deny,
    approvals,
    review,
    rules,
    tool,
    submit,
    allowHandler,
  };
  if (request.kind === 'tool' || request.kind === 'plan') {
    addToolOrPlan(parts);
  } else if (request.kind === 'link') {
    addLink(parts);
  } else {
    addQuestions(parts);
  }

  if (review.blocked) {
    warning.hidden = false;
    warning.textContent =
      'This request is too large to review here, so it cannot be approved from the browser. Deny it, or handle it in the terminal.';
    for (const button of approvals) {
      button.disabled = true;
    }
  }
  card.dataset.blocked = String(review.blocked);
  card.dataset.rules = String(rules.length);

  if (request.defaultToNo || review.blocked) {
    setTimeout(() => {
      if (isEditable(document.activeElement)) {
        announce.textContent = `${title}. Needs your decision before it can go ahead.`;
      } else {
        deny.focus();
      }
    }, 0);
  }
  return card;
}

/**
 * Stands in for a card whose request could not be shown, so the session is never left waiting on
 * an approval nobody can give.
 * @param {PermissionRequest} request
 * @param {CardDeps} deps
 * @returns {HTMLElement}
 */
function buildFallbackCard(request, deps) {
  const error = make(
    'p',
    { class: 'perm-error', role: 'alert' },
    'That did not go through. Try again.',
  );
  error.hidden = true;
  const deny = actionButton(DENY_LABELS[request.kind], 'deny', 'secondary', `${ALT}D`);
  deny.addEventListener('click', async () => {
    if (deps.isGuarded()) {
      return;
    }
    deny.disabled = true;
    error.hidden = true;
    if (!(await deps.decide(request.requestId, { decision: 'deny' }))) {
      deny.disabled = false;
      error.hidden = false;
    }
  });
  const card = make(
    'section',
    {
      class: `perm-card perm-${request.kind}`,
      role: 'group',
      'aria-label': 'Request that cannot be shown',
      'data-request-id': request.requestId,
    },
    make('h3', null, 'This request cannot be shown'),
    make(
      'p',
      { class: 'muted' },
      'Claude is waiting on a decision. Deny it, or handle it in the terminal.',
    ),
    error,
    make('div', { class: 'perm-actions' }, deny),
  );
  card.dataset.blocked = 'true';
  card.dataset.rules = '0';
  return card;
}

/**
 * @param {unknown} raw
 * @param {() => void} onChange
 * @returns {{element: HTMLElement, question: string, answer: () => string|null}}
 */
function buildQuestion(raw, onChange) {
  /** @type {Record<string, unknown>} */
  const data = typeof raw === 'object' && raw !== null ? { ...raw } : {};
  const question = String(data.question ?? '');
  const multi = data.multiSelect === true;
  /** @type {{label?: unknown, description?: unknown, preview?: unknown}[]} */
  const options = (Array.isArray(data.options) ? data.options : []).filter(
    (option) => typeof option === 'object' && option !== null,
  );
  const group = `question-${questionCounter++}`;
  const other = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'text',
      placeholder: 'Other…',
      'aria-label': `Other answer for ${question}`,
      maxlength: MAX_ANSWER_CHARS,
      autocomplete: 'off',
    })
  );

  /** @type {HTMLInputElement[]} */
  const inputs = [];
  other.addEventListener('input', () => {
    if (!multi && other.value.trim() !== '') {
      for (const input of inputs) {
        input.checked = false;
      }
    }
    onChange();
  });
  const tiles = options.map((option) => {
    const input = /** @type {HTMLInputElement} */ (
      make('input', {
        type: multi ? 'checkbox' : 'radio',
        name: group,
        value: String(option.label ?? ''),
      })
    );
    input.addEventListener('change', () => {
      if (!multi && input.checked) {
        other.value = '';
      }
      onChange();
    });
    inputs.push(input);
    return make(
      'label',
      { class: 'option' },
      input,
      make(
        'span',
        { class: 'option-text' },
        make('span', { class: 'option-label' }, revealInvisible(String(option.label ?? ''))),
        option.description
          ? make('span', { class: 'option-desc' }, revealInvisible(String(option.description)))
          : null,
        typeof option.preview === 'string'
          ? make('span', { class: 'option-preview' }, renderMd(option.preview))
          : null,
      ),
    );
  });

  const element = make(
    'div',
    { class: 'question', role: 'group', 'aria-label': question },
    data.header ? make('span', { class: 'chip' }, revealInvisible(String(data.header))) : null,
    make('p', { class: 'question-text' }, revealInvisible(question)),
    make('div', { class: 'options' }, tiles),
    other,
  );

  return {
    element,
    question,
    answer() {
      const labels = inputs.filter((input) => input.checked).map((input) => input.value);
      const free = other.value.trim();
      if (free !== '') {
        return multi ? [...labels, free].join(', ') : free;
      }
      return labels.length > 0 ? labels.join(', ') : null;
    },
  };
}

/**
 * @param {{decide: (sessionId: string, requestId: string, body: DecisionBody) => Promise<boolean>}} deps
 */
export function createPinned({ decide }) {
  const element = make('div', { class: 'pinned', hidden: true });
  /** @type {Map<string, PermissionEntry>} */
  let entries = new Map();
  let idsKey = '';
  let guardUntil = 0;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let guardTimer = null;

  const isGuarded = () => Date.now() < guardUntil;

  function startGuard() {
    guardUntil = Date.now() + APPROVAL_GUARD_MS;
    element.classList.add('guarded');
    if (guardTimer !== null) {
      clearTimeout(guardTimer);
    }
    guardTimer = setTimeout(() => element.classList.remove('guarded'), APPROVAL_GUARD_MS);
  }

  /** @returns {HTMLElement|null} the card with focus, else the first mostly visible one */
  function targetCard() {
    const cards = [...element.querySelectorAll('.perm-card')].filter(
      (card) => card instanceof HTMLElement,
    );
    if (cards.length <= 1) {
      return cards[0] ?? null;
    }
    const focused = cards.find((card) => card.contains(document.activeElement));
    if (focused) {
      return focused;
    }
    const frame = element.getBoundingClientRect();
    const visible = cards.find((card) => {
      const box = card.getBoundingClientRect();
      const shown = Math.min(box.bottom, frame.bottom) - Math.max(box.top, frame.top);
      return box.height > 0 && shown / box.height >= MIN_VISIBLE_RATIO;
    });
    return visible ?? cards[0] ?? null;
  }

  return {
    el: element,
    /** @param {AppState} state */
    update(state) {
      const pending = pendingEntries(state);
      const sessionId = state.route.view === 'session' ? state.route.id : '';
      entries = new Map(pending.map((entry) => [entry.request.requestId, entry]));
      element.hidden = pending.length === 0;
      const key = [...entries.keys()].join();
      if (key !== idsKey) {
        idsKey = key;
        startGuard();
      }
      reconcile(
        element,
        [...entries.keys()],
        () => 1,
        (requestId) => {
          const entry = /** @type {PermissionEntry} */ (entries.get(requestId));
          const deps = {
            cwd: openCwd(state) ?? state.info?.defaultCwd ?? '',
            truncated: entry.truncated,
            isGuarded,
            decide: (/** @type {string} */ requestId, /** @type {DecisionBody} */ body) =>
              decide(sessionId, requestId, body),
          };
          try {
            return buildCard(entry.request, deps);
          } catch (err) {
            console.error('permission card failed', err instanceof Error ? err.message : '');
            return buildFallbackCard(entry.request, deps);
          }
        },
      );
    },
    /**
     * @returns {{allow: boolean, allowSession: boolean}|null} what the shortcuts may do for the target card
     */
    target() {
      const card = targetCard();
      const entry = card ? entries.get(card.dataset.requestId ?? '') : undefined;
      if (!card || !entry) {
        return null;
      }
      const approvable = card.dataset.blocked !== 'true' && !entry.request.defaultToNo;
      return { allow: approvable, allowSession: approvable && card.dataset.rules === '1' };
    },
    /** @param {DecisionAction} action */
    trigger(action) {
      if (isGuarded()) {
        return;
      }
      const button = targetCard()?.querySelector(`[data-action="${action}"]`);
      if (button instanceof HTMLButtonElement && !button.disabled) {
        button.click();
      }
    },
  };
}
