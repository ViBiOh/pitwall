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
import { make, reconcile } from './dom.js';
import { renderMd } from './md.js';
import { IS_APPLE } from './platform.js';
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
 * @param {Element|null} node
 * @returns {boolean} whether stealing focus from it would interrupt typing
 */
function isEditing(node) {
  return (
    node instanceof HTMLElement &&
    (node.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName))
  );
}

/**
 * @param {string} letter
 * @returns {HTMLElement}
 */
function hint(letter) {
  return make(
    'span',
    { class: 'kbd', 'aria-hidden': 'true' },
    `${IS_APPLE ? '⌥' : 'Alt+'}${letter}`,
  );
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

  const buttons = () => [...card.querySelectorAll('button')];
  let blocked = deps.truncated;

  /**
   * @param {DecisionBody} decision
   * @param {() => void} [afterStart] runs in the same tick as the click, once the decision request is on its way
   */
  async function submit(decision, afterStart) {
    if (deps.isGuarded()) {
      return;
    }
    for (const button of buttons()) {
      button.disabled = true;
    }
    error.hidden = true;
    const pending = deps.decide(request.requestId, decision);
    afterStart?.();
    const accepted = await pending;
    if (!accepted) {
      for (const button of buttons()) {
        button.disabled = blocked && approvals.includes(button);
      }
      error.textContent = 'That did not go through. Try again.';
      error.hidden = false;
    }
  }

  const deny = actionButton(DENY_LABELS[request.kind], 'deny', 'secondary', 'D');
  deny.addEventListener('click', () => submit({ decision: 'deny' }));

  /** @param {() => DecisionBody|null} build */
  const allowHandler = (build) => () => {
    const decision = build();
    if (decision) {
      submit(decision);
    }
  };

  /** @type {HTMLButtonElement[]} */
  const approvals = [];

  if (request.kind === 'tool' || request.kind === 'plan') {
    if (tool) {
      const view = detailView(tool, null);
      body.append(...view.nodes);
      blocked ||= !view.complete;
    } else {
      body.append(renderMd(typeof request.input.plan === 'string' ? request.input.plan : ''));
    }
    const quick = !request.defaultToNo && !blocked;
    const allow = actionButton(
      request.kind === 'plan' ? 'Approve plan' : 'Allow once',
      'allow',
      'primary',
      quick ? 'A' : null,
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
        quick && rules.length === 1 ? 'S' : null,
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
      const reveal = make(
        'button',
        { type: 'button', class: 'link-button' },
        'Deny with feedback…',
      );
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
        if (event.key === 'Enter' && !event.isComposing && event.keyCode !== IME_KEY_CODE) {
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
  } else if (request.kind === 'link') {
    body.append(
      make('p', null, revealInvisible(request.message ?? '')),
      make('code', { class: 'tool-path' }, revealInvisible(request.url ?? '')),
    );
    const open = actionButton(
      'Open sign-in page',
      'allow',
      'primary',
      request.defaultToNo ? null : 'A',
    );
    open.addEventListener('click', () => {
      const href = request.url ? safeHref(request.url) : null;
      if (href !== null) {
        submit({ decision: 'allow' }, () => window.open(href, '_blank', 'noopener,noreferrer'));
      }
    });
    actions.append(deny, open);
  } else {
    const questions = Array.isArray(request.input.questions) ? request.input.questions : [];
    const collectors = questions.map((question) => buildQuestion(question, () => refresh()));
    for (const collector of collectors) {
      body.append(collector.element);
    }
    const submitButton = actionButton(
      'Submit answers',
      'allow',
      'primary',
      request.defaultToNo || blocked ? null : 'A',
    );
    const refresh = () => {
      submitButton.disabled =
        blocked || collectors.some((collector) => collector.answer() === null);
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

  if (blocked) {
    warning.hidden = false;
    warning.textContent =
      'This request is too large to review here, so it cannot be approved from the browser. Deny it, or handle it in the terminal.';
    for (const button of approvals) {
      button.disabled = true;
    }
  }
  card.dataset.blocked = String(blocked);
  card.dataset.rules = String(rules.length);

  if (request.defaultToNo || blocked) {
    setTimeout(() => {
      if (isEditing(document.activeElement)) {
        announce.textContent = `${title}. Needs your decision before it can go ahead.`;
      } else {
        deny.focus();
      }
    }, 0);
  }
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
  const options = Array.isArray(data.options) ? data.options : [];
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
  other.addEventListener('input', onChange);

  /** @type {HTMLInputElement[]} */
  const inputs = [];
  const tiles = options.map((option) => {
    const input = /** @type {HTMLInputElement} */ (
      make('input', {
        type: multi ? 'checkbox' : 'radio',
        name: group,
        value: String(option.label ?? ''),
      })
    );
    input.addEventListener('change', onChange);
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
          return buildCard(entry.request, {
            cwd: openCwd(state) ?? state.info?.defaultCwd ?? '',
            truncated: entry.truncated,
            isGuarded,
            decide: (requestId, body) => decide(sessionId, requestId, body),
          });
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
