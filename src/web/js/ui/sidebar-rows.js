import { ICON_SMALL } from '../constants.js';
import {
  MODE_LABELS,
  contextLabel,
  cost,
  meterLevel,
  plural,
  relativeTime,
  revealInvisible,
} from '../lib/format.js';
import { dotKind } from '../lib/projects.js';
import { modelName } from '../lib/selectors.js';
import { backgroundLabel, queuedLabel } from '../lib/tasks.js';
import { make } from './dom.js';
import { icon } from './icons.js';
import { meter } from './meter.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../../../protocol.js').SessionStatus} SessionStatus */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */

/** @type {Record<Exclude<SessionStatus, 'idle'> | 'unread', string>} */
export const DOT_LABELS = {
  failed: 'Failed',
  awaiting: 'Waiting for your approval',
  running: 'Working',
  background: 'Working in the background',
  unread: 'Finished, not read yet',
};

/**
 * @param {SessionSummary} session
 * @param {boolean} unread
 */
function statusDot(session, unread) {
  const kind = dotKind(session, unread);
  if (kind === null) {
    return null;
  }
  return make(
    'span',
    { class: `status-dot dot-${kind}`, title: DOT_LABELS[kind] },
    make('span', { class: 'sr-only' }, DOT_LABELS[kind]),
  );
}

/**
 * @param {SessionSummary} session
 * @param {AppState} state
 * @returns {HTMLElement[]}
 */
function liveDetails(session, state) {
  const model = modelName(state, session);
  const usage = session.context;
  const turns = plural(session.turns, 'turn');
  return [
    make(
      'span',
      { class: 'card-meta' },
      model === null ? null : make('span', null, revealInvisible(model)),
      make('span', null, MODE_LABELS[session.permissionMode] ?? session.permissionMode),
      branchLabel(session.gitBranch),
    ),
    make(
      'span',
      { class: 'card-meta' },
      usage === null ? null : contextGauge(usage),
      session.costUsd === null ? null : make('span', null, cost(session.costUsd)),
      make('span', null, turns),
    ),
  ];
}

/** @param {import('../../../protocol.js').ContextUsage} usage */
function contextGauge(usage) {
  const label = contextLabel(usage);
  return make(
    'span',
    { class: 'card-context', title: label },
    meter({
      className: 'context-meter',
      reading: { percent: usage.percentage, level: meterLevel(usage.percentage), label },
    }),
  );
}

/**
 * @param {PastSession} item
 * @param {AppState} state
 * @returns {string|null} the agent the session ran on, named only when the server offers several
 */
function pastAgent(item, state) {
  const harnesses = state.info?.harnesses ?? [];
  if (harnesses.length < 2) {
    return null;
  }
  return harnesses.find((harness) => harness.id === item.harness)?.label ?? item.harness;
}

/**
 * @param {PastSession} item
 * @param {string|null} agent
 * @returns {HTMLElement[]}
 */
function pastDetails(item, agent) {
  if (!item.archived && item.gitBranch === null && agent === null) {
    return [];
  }
  return [
    make(
      'span',
      { class: 'card-meta' },
      agent === null ? null : make('span', { class: 'chip' }, revealInvisible(agent)),
      item.archived ? make('span', { class: 'chip' }, 'archived') : null,
      branchLabel(item.gitBranch),
    ),
  ];
}

/** @param {string|null} branch */
function branchLabel(branch) {
  return branch === null
    ? null
    : make(
        'span',
        { class: 'card-branch', title: branch },
        icon('branch', ICON_SMALL),
        make('span', null, revealInvisible(branch)),
      );
}

/**
 * @param {SessionSummary} session
 * @param {AppState} state
 * @param {string|null} selected
 * @param {number} now
 * @returns {string}
 */
export function liveSignature(session, state, selected, now) {
  return [
    session.title,
    session.status,
    session.queued,
    session.backgroundTasks,
    relativeTime(session.lastActivityAt, now),
    session.id === selected,
    state.attention.includes(session.id),
    modelName(state, session),
    session.permissionMode,
    session.gitBranch,
    session.context?.percentage,
    session.context?.totalTokens,
    session.costUsd,
    session.turns,
  ].join('|');
}

/**
 * @param {PastSession} item
 * @param {AppState} state
 * @param {string|null} selected
 * @param {number} now
 * @returns {string}
 */
export function pastSignature(item, state, selected, now) {
  return [
    item.title,
    pastAgent(item, state),
    relativeTime(item.lastModified, now),
    item.gitBranch,
    item.archived,
    item.id === selected,
  ].join('|');
}

/**
 * @param {object} deps
 * @param {(sessionId: string) => void} deps.onOpen
 * @param {(sessionId: string, title: string, item: PastSession|null) => HTMLElement} deps.menuTrigger
 */
export function createRows({ onOpen, menuTrigger }) {
  /**
   * @param {SessionSummary} session
   * @param {AppState} state
   * @param {string|null} selected
   * @param {number} now
   */
  function liveRow(session, state, selected, now) {
    const unread = state.attention.includes(session.id);
    return make(
      'li',
      { class: 'session-row' },
      make(
        'button',
        {
          type: 'button',
          class: [
            'row-button session-card',
            unread && 'is-unread',
            session.status === 'awaiting' && 'is-awaiting',
          ]
            .filter(Boolean)
            .join(' '),
          'aria-current': session.id === selected ? 'page' : false,
          'data-session': session.id,
          on: { click: () => onOpen(session.id) },
        },
        make(
          'span',
          { class: 'card-head' },
          statusDot(session, unread),
          make(
            'span',
            { class: 'row-title', title: revealInvisible(session.title) },
            revealInvisible(session.title),
            // An idle unread card says so through its dot; the others only show it in bold
            unread && session.status !== 'idle'
              ? make('span', { class: 'sr-only' }, ', unread')
              : null,
          ),
          session.queued > 0
            ? make(
                'span',
                { class: 'bg-marker queued-marker', title: queuedLabel(session.queued) },
                icon('clock', ICON_SMALL),
                session.queued,
                make('span', { class: 'sr-only' }, ' queued'),
              )
            : null,
          session.backgroundTasks > 0
            ? make(
                'span',
                { class: 'bg-marker', title: backgroundLabel(session.backgroundTasks) },
                icon('activity', ICON_SMALL),
                session.backgroundTasks,
              )
            : null,
          make('span', { class: 'row-meta' }, relativeTime(session.lastActivityAt, now)),
        ),
        ...liveDetails(session, state),
      ),
      menuTrigger(session.id, session.title, null),
    );
  }

  /**
   * @param {PastSession} item
   * @param {AppState} state
   * @param {string|null} selected
   * @param {number} now
   */
  function pastRow(item, state, selected, now) {
    return make(
      'li',
      { class: item.archived ? 'session-row is-archived' : 'session-row' },
      make(
        'button',
        {
          type: 'button',
          class: 'row-button row-muted session-card',
          'aria-current': item.id === selected ? 'page' : false,
          'data-session': item.id,
          on: { click: () => onOpen(item.id) },
        },
        make(
          'span',
          { class: 'card-head' },
          make(
            'span',
            { class: 'row-title', title: revealInvisible(item.title) },
            revealInvisible(item.title),
          ),
          make('span', { class: 'row-meta' }, relativeTime(item.lastModified, now)),
        ),
        ...pastDetails(item, pastAgent(item, state)),
      ),
      menuTrigger(item.id, item.title, item),
    );
  }

  return { liveRow, pastRow };
}
