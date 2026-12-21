import {
  HOME_RECENT,
  ICON_SMALL,
  PIN_THRESHOLD_PX,
  STREAMING_RENDER_MS,
  TRANSCRIPT_RENDER_WINDOW,
  TRANSCRIPT_SHOW_EARLIER,
} from '../constants.js';
import { duration, relativeTime, revealInvisible } from '../lib/format.js';
import { fileChipLabel, imageChipLabel } from '../lib/attachment-types.js';
import { splitWritten } from '../lib/markdown.js';
import { openCwd, openSummary, shownTranscript } from '../lib/selectors.js';
import { stillRunningLabel } from '../lib/tasks.js';
import { currentTheme, productName } from '../lib/theme.js';
import { highlighted } from './code.js';
import { copyButton } from './copy-button.js';
import { make, reconcile, resetReconcile, setChildren } from './dom.js';
import { icon } from './icons.js';
import { KEYS, withShortcut } from './platform.js';
import { renderMd } from './md.js';
import { inBackground, renderToolCard } from './tool-card.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../lib/transcript.js').Item} Item */
/** @typedef {import('../lib/transcript.js').ShellItem} ShellItem */
/** @typedef {import('../lib/transcript.js').TextItem} TextItem */
/** @typedef {import('../lib/transcript.js').ShellResult} ShellResult */
/** @typedef {import('../lib/transcript.js').Transcript} Transcript */

/**
 * @param {Item} item
 * @param {Record<string, Item>} items
 * @param {number} background tasks still running after this turn, for the latest turn line only
 * @param {boolean} live
 * @param {ReadonlySet<string>} liveTasks
 * @returns {string}
 */
function signature(item, items, background, live, liveTasks) {
  if (item.kind === 'turn') {
    return `${item.rev}:${background}`;
  }
  if (item.kind === 'shell') {
    return `${item.rev}:${live}`;
  }
  if (item.kind !== 'tool') {
    return String(item.rev);
  }
  const children = item.children.map((key) => items[key]?.rev ?? 0).join(',');
  return `${item.rev}:${children}:${inBackground(item, liveTasks)}`;
}

/**
 * @param {string} text
 * @returns {(string|HTMLElement)[]}
 */
function asWritten(text) {
  return splitWritten(text).map((part) => {
    switch (part.kind) {
      case 'text':
        return part.value;
      case 'link':
        return make(
          'a',
          { href: part.href, target: '_blank', rel: 'noopener noreferrer' },
          revealInvisible(part.href),
        );
      case 'code':
        return make('code', null, revealInvisible(part.value));
      case 'block':
        return make(
          'pre',
          { class: 'bubble-code' },
          make('code', null, highlighted(part.text, part.lang)),
        );
    }
  });
}

/**
 * @param {ShellResult} result
 * @returns {{failed: boolean, labels: string[]}}
 */
function shellOutcome(result) {
  const labels = [];
  let failed = true;
  if (result.cancelled) {
    labels.push('Cancelled');
  } else if (result.timedOut) {
    labels.push(`Timed out after ${duration(result.durationMs)}`);
  } else if (result.exitCode !== null && result.exitCode !== 0) {
    labels.push(`Exit code ${result.exitCode}`);
  } else if (result.signal !== null) {
    labels.push(`Ended by ${result.signal}`);
  } else {
    failed = false;
    if (result.durationMs > 0) {
      labels.push(duration(result.durationMs));
    }
  }
  if (result.truncated) {
    labels.push('Output truncated');
  }
  if (result.stdout === '' && result.stderr === '' && !result.cancelled) {
    labels.push('No output');
  }
  return { failed, labels };
}

/**
 * A command the user ran, shown as what they did rather than as a tool of Claude's.
 * @param {ShellItem} item
 * @param {boolean} live whether a result can still come
 * @returns {Node}
 */
function renderShell(item, live) {
  const { result } = item;
  /** @type {import('./dom.js').Child} */
  let footer;
  if (result === null) {
    footer = live
      ? make(
          'div',
          { class: 'shell-meta' },
          make('span', { class: 'tool-status status-running' }, icon('spinner', ICON_SMALL)),
          'Queued or running',
        )
      : make('div', { class: 'shell-meta' }, 'No result recorded');
  } else {
    const { failed, labels } = shellOutcome(result);
    footer = make(
      'div',
      { class: 'shell-meta' },
      make(
        'span',
        { class: `tool-status status-${failed ? 'error' : 'done'}` },
        icon(failed ? 'x' : 'check', ICON_SMALL),
      ),
      labels.join(' · '),
    );
  }
  return make(
    'div',
    { class: 'msg msg-shell' },
    make(
      'div',
      { class: 'shell-card', 'aria-label': 'Shell command' },
      make(
        'div',
        { class: 'shell-command' },
        make('span', { class: 'shell-prompt', 'aria-hidden': 'true' }, '!'),
        make('code', null, highlighted(item.command, 'bash')),
      ),
      result !== null && result.stdout !== ''
        ? make('pre', { class: 'shell-output' }, result.stdout)
        : null,
      result !== null && result.stderr !== ''
        ? make('pre', { class: 'shell-output shell-stderr' }, result.stderr)
        : null,
      footer,
    ),
  );
}

/**
 * Copy for every settled answer; fork only for one of the main conversation that the transcript
 * already holds, which is the point the copy is cut at.
 * @param {TextItem} item
 * @param {(uuid: string) => Promise<void>} fork
 * @returns {HTMLElement}
 */
function answerActions(item, fork) {
  const copy = copyButton(item.text, 'Copy as Markdown');
  const { uuid } = item;
  if (uuid === null || item.parentToolUseId !== null) {
    return make('div', { class: 'msg-actions' }, copy);
  }
  const forkButton = /** @type {HTMLButtonElement} */ (
    make(
      'button',
      {
        type: 'button',
        class: 'icon-button small',
        'aria-label': 'Fork from here',
        title: 'Fork from here',
      },
      icon('branch', ICON_SMALL),
    )
  );
  forkButton.addEventListener('click', async () => {
    forkButton.disabled = true;
    await fork(uuid);
    forkButton.disabled = false;
  });
  return make('div', { class: 'msg-actions' }, forkButton, copy);
}

/**
 * @param {Item} item
 * @param {{cwd: string, live: boolean, items: Record<string, Item>, liveTasks: ReadonlySet<string>, openImage: (uuid: string, index: number, label: string) => void, fork: (uuid: string) => Promise<void>, writeShellCommand: (command: string) => void}} ctx
 * @param {number} background
 * @param {Node|null} previous
 * @returns {Node}
 */
function renderItem(item, ctx, background, previous) {
  switch (item.kind) {
    case 'user':
      return make(
        'div',
        { class: 'msg msg-user' },
        make(
          'div',
          { class: 'bubble' },
          item.images.length + item.files.length > 0
            ? make(
                'ul',
                { class: 'bubble-attachments', 'aria-label': 'Attachments' },
                item.images.map((image, index) =>
                  make(
                    'li',
                    null,
                    make(
                      'button',
                      {
                        type: 'button',
                        class: 'attachment-chip',
                        title: 'Show the image',
                        on: {
                          click: () => ctx.openImage(item.uuid, index, imageChipLabel(image)),
                        },
                      },
                      imageChipLabel(image),
                    ),
                  ),
                ),
                item.files.map((file) =>
                  make('li', null, make('span', { class: 'attachment-chip' }, fileChipLabel(file))),
                ),
              )
            : null,
          item.text === '' ? null : make('div', { class: 'bubble-text' }, asWritten(item.text)),
        ),
      );
    case 'text': {
      const className = `msg msg-assistant${item.streaming ? ' streaming' : ''}`;
      const copy = item.streaming ? null : answerActions(item, ctx.fork);
      // The same element across redraws keeps the height the browser measured, where a fresh one
      // would get a frame at the content-visibility estimate
      if (previous instanceof HTMLElement && previous.classList.contains('msg-assistant')) {
        previous.className = className;
        const body = renderMd(item.text, previous.firstChild, ctx.writeShellCommand);
        if (body === previous.firstChild) {
          previous.querySelector('.msg-actions')?.remove();
          if (copy !== null) {
            previous.appendChild(copy);
          }
        } else {
          setChildren(previous, body, copy);
        }
        return previous;
      }
      return make(
        'div',
        { class: className },
        renderMd(item.text, null, ctx.writeShellCommand),
        copy,
      );
    }
    case 'thinking':
      return make(
        'details',
        { class: 'thinking' },
        make('summary', null, 'Thinking'),
        make('pre', null, item.text),
      );
    case 'tool':
      return renderToolCard(item, ctx, previous);
    case 'notice':
      return make('div', { class: `notice notice-${item.level}` }, item.text);
    case 'turn': {
      let label = `Done in ${duration(item.durationMs)}`;
      if (item.subtype === 'interrupted') {
        label = 'Interrupted';
      } else if (!item.ok) {
        label = `Error: ${item.errors.length > 0 ? item.errors.join('; ') : item.subtype}`;
      }
      return make(
        'div',
        { class: `turn-meta${item.ok ? '' : ' turn-error'}` },
        label,
        background > 0
          ? make('span', { class: 'turn-background' }, stillRunningLabel(background))
          : null,
      );
    }
    case 'shell':
      return renderShell(item, ctx.live);
  }
}

/**
 * @param {Transcript} transcript
 * @param {string|undefined} userKey the last message sent
 * @returns {boolean} the turn that answers it has ended
 */
function turnEnded({ order, items }, userKey) {
  for (let i = order.length - 1; i >= 0 && order[i] !== userKey; i--) {
    if (items[order[i]].kind === 'turn') {
      return true;
    }
  }
  return false;
}

/**
 * @param {object} deps
 * @param {{newSession: () => void, openSession: (sessionId: string) => void, retryHistory: (sessionId: string) => void, openImage: (sessionId: string, uuid: string, index: number, label: string) => void, fork: (sessionId: string, upToMessageId: string) => Promise<void>, writeShellCommand: (command: string) => void}} deps.actions
 */
export function createTranscriptView({ actions }) {
  const items = make('div', { class: 'items' });
  const divider = make(
    'div',
    { class: 'divider', hidden: true },
    'Earlier messages are not kept in memory.',
  );
  const earlier = make('button', {
    type: 'button',
    class: 'link-button show-earlier',
    hidden: true,
  });
  const working = make('div', { class: 'working', role: 'status' });
  const inner = make('div', { class: 'transcript-inner' }, divider, earlier, items, working);
  const home = make('div', { class: 'home' });
  const pill = make(
    'button',
    { type: 'button', class: 'new-pill', hidden: true },
    'New messages ↓',
  );
  const scroller = make(
    'section',
    { class: 'transcript', 'aria-label': 'Conversation' },
    inner,
    home,
  );
  const root = make('div', { class: 'transcript-wrap' }, scroller, pill);

  let mode = '';
  let homeKey = '';
  // null when the element shows something no status wrote, so the next status always rewrites it
  /** @type {string|null} */
  let workingKey = '';
  /** @type {string|undefined} */
  let lastUserKey;
  // A live session's history arrives over the stream in pieces after it opens, so the view stays at
  // the bottom until the stream says all of it is there
  let opening = false;
  // From a send to the end of its turn, a reader at the bottom stays there as tool calls and
  // "Working…" come, but text that streams is never followed: the pill says it goes on below
  let inTurn = false;
  let windowStart = 0;
  /** @type {string|null} */
  let windowKey = null;
  let renderedLength = 0;
  let renderedRev = 0;
  /** @type {Map<string, {rev: number, at: number}>} */
  const streamed = new Map();
  /** @type {ReturnType<typeof setTimeout>|null} */
  let streamTimer = null;
  /** @type {AppState|null} */
  let lastState = null;
  /** @type {{transcript: Transcript, summary: unknown, cwd: string, tasks: unknown}|null} */
  let lastInput = null;

  const nearBottom = () =>
    scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= PIN_THRESHOLD_PX;
  // Where the view last put the reader: text that streams in below never moves it, so a reader
  // still about there has not scrolled away
  let placedTop = 0;
  const toBottom = () => {
    scroller.scrollTop = scroller.scrollHeight;
    placedTop = scroller.scrollTop;
    pill.hidden = true;
    // Items off screen are laid out at an estimated height until they render, so the bottom moves
    // once the frame settles
    requestAnimationFrame(() => {
      scroller.scrollTop = scroller.scrollHeight;
      placedTop = scroller.scrollTop;
    });
  };
  scroller.addEventListener('scroll', () => {
    if (nearBottom()) {
      pill.hidden = true;
    }
  });
  pill.addEventListener('click', toBottom);
  earlier.addEventListener('click', () => {
    windowStart = Math.max(0, windowStart - TRANSCRIPT_SHOW_EARLIER);
    windowKey = lastInput?.transcript.order[windowStart] ?? null;
    if (lastState !== null) {
      renderFrom(lastState, true);
    }
  });

  /**
   * Rewritten only when the status changes: a live region repeats whatever is replaced inside it.
   * @param {string} status
   * @param {...import('./dom.js').Child} children
   */
  function setWorking(status, ...children) {
    if (status === workingKey) {
      return;
    }
    workingKey = status;
    setChildren(working, ...children);
  }

  /**
   * @param {import('../../../protocol.js').SessionSummary|undefined} summary
   * @param {boolean} streaming the newest item is an answer still arriving
   */
  function showWorking(summary, streaming) {
    if (summary?.status === 'awaiting') {
      setWorking('awaiting', 'Waiting for your answer');
    } else if (summary?.status === 'running' && !streaming) {
      setWorking('running', make('span', { class: 'pulse-dot' }), 'Working…');
    } else {
      setWorking('');
    }
  }

  /**
   * @param {string|undefined} userKey the last message sent
   * @param {boolean} streaming the newest item is an answer still arriving
   * @returns {boolean} whether the view goes to the bottom: a new message, or a turn the reader is following
   */
  function followsTurn(userKey, streaming) {
    if (userKey !== lastUserKey) {
      lastUserKey = userKey;
      return true;
    }
    return (
      inTurn && !streaming && (nearBottom() || scroller.scrollTop >= placedTop - PIN_THRESHOLD_PX)
    );
  }

  /** @param {Transcript} transcript */
  function scheduleStreamingRender(transcript) {
    if (streamTimer !== null) {
      clearTimeout(streamTimer);
      streamTimer = null;
    }
    if (streamingBehind(transcript)) {
      streamTimer = setTimeout(() => {
        streamTimer = null;
        if (lastState !== null) {
          renderFrom(lastState, true);
        }
      }, STREAMING_RENDER_MS);
    }
  }

  /**
   * @param {'home'|'message'} view
   * @param {string} [message]
   */
  function showPlain(view, message) {
    inner.hidden = view === 'home';
    home.hidden = view !== 'home';
    pill.hidden = true;
    if (view === 'message') {
      resetReconcile(items);
      divider.hidden = true;
      earlier.hidden = true;
      lastInput = null;
      workingKey = null;
      setChildren(working, message ?? '');
    }
  }

  /** @param {AppState} state */
  function renderHome(state) {
    showPlain('home');
    const recent = state.past.items.slice(0, HOME_RECENT);
    const now = Date.now();
    const theme = currentTheme(state);
    const key = [
      theme.id,
      state.info?.defaultCwd ?? '',
      ...recent.map((past) => `${past.id}|${past.title}|${relativeTime(past.lastModified, now)}`),
    ].join('\n');
    if (key === homeKey) {
      return;
    }
    homeKey = key;
    setChildren(
      home,
      make('h1', { class: 'wordmark' }, productName(theme)),
      theme.greeting === null ? null : make('p', { class: 'theme-greeting' }, theme.greeting),
      make('p', { class: 'cwd muted' }, state.info?.defaultCwd ?? ''),
      make(
        'button',
        {
          type: 'button',
          class: 'primary',
          ...withShortcut('New session', KEYS.pickProject),
          on: { click: () => actions.newSession() },
        },
        icon('plus'),
        'New session',
      ),
      recent.length > 0
        ? make(
            'div',
            { class: 'home-recent' },
            make('h2', null, 'Recent'),
            make(
              'ul',
              null,
              recent.map((past) =>
                make(
                  'li',
                  null,
                  make(
                    'button',
                    {
                      type: 'button',
                      class: 'row-button',
                      on: { click: () => actions.openSession(past.id) },
                    },
                    make('span', { class: 'row-title' }, revealInvisible(past.title)),
                    make('span', { class: 'row-meta' }, relativeTime(past.lastModified, now)),
                  ),
                ),
              ),
            ),
          )
        : null,
    );
  }

  /**
   * @param {string[]} order
   * @returns {string[]} the keys on screen: the latest window, widened by "Show earlier"
   */
  function visibleKeys(order) {
    if (windowKey === null || order[windowStart] !== windowKey) {
      const found = windowKey === null ? -1 : order.indexOf(windowKey);
      windowStart = found === -1 ? Math.max(0, order.length - TRANSCRIPT_RENDER_WINDOW) : found;
      windowKey = order[windowStart] ?? null;
    }
    return windowStart === 0 ? order : order.slice(windowStart);
  }

  /**
   * @param {Transcript} transcript
   * @param {string} itemKey
   * @param {number} background
   * @param {boolean} live
   * @param {ReadonlySet<string>} liveTasks
   * @returns {string}
   */
  function signatureOf(transcript, itemKey, background, live, liveTasks) {
    const item = transcript.items[itemKey];
    if (item.kind !== 'text' || !item.streaming) {
      streamed.delete(itemKey);
      return signature(item, transcript.items, background, live, liveTasks);
    }
    const prior = streamed.get(itemKey);
    const now = Date.now();
    if (prior && prior.rev !== item.rev && now - prior.at < STREAMING_RENDER_MS) {
      return String(prior.rev);
    }
    if (!prior || prior.rev !== item.rev) {
      streamed.set(itemKey, { rev: item.rev, at: now });
    }
    return String(item.rev);
  }

  /**
   * @param {Transcript} transcript
   * @returns {boolean} whether a streaming item on screen shows an older revision than the transcript holds
   */
  function streamingBehind(transcript) {
    return transcript.streaming.some((itemKey) => {
      const shown = streamed.get(itemKey);
      return shown !== undefined && shown.rev !== transcript.items[itemKey]?.rev;
    });
  }

  /**
   * @param {AppState} state
   * @param {boolean} force draw even when nothing it depends on has changed
   */
  function renderFrom(state, force) {
    lastState = state;
    const { route } = state;
    if (route.view !== 'home') {
      homeKey = '';
    }
    if (route.view === 'home') {
      mode = 'home';
      renderHome(state);
      return;
    }
    const summary = openSummary(state);
    if (summary?.started === false && summary.status !== 'failed') {
      mode = 'unstarted';
      showPlain('message', 'Start a new session below.');
      return;
    }
    const shown = shownTranscript(state, route.id);
    if (shown) {
      renderTranscript(state, shown.transcript, summary, `${shown.source}:${route.id}`, force);
      return;
    }
    const past = state.history[route.id];
    mode = `pending:${route.id}`;
    if (past && 'error' in past) {
      showPlain('message', past.error);
      working.append(
        make(
          'button',
          {
            type: 'button',
            class: 'link-button',
            on: { click: () => actions.retryHistory(route.id) },
          },
          'Retry',
        ),
      );
      return;
    }
    showPlain('message', 'Loading…');
  }

  /**
   * @param {AppState} state
   * @param {Transcript} transcript
   * @param {import('../../../protocol.js').SessionSummary|undefined} summary
   * @param {string} key
   * @param {boolean} force
   */
  function renderTranscript(state, transcript, summary, key, force) {
    const switched = mode !== key;
    if (switched) {
      opening = key.startsWith('live:');
    }
    const replayDone =
      opening && state.route.view === 'session' && state.replayed === state.route.id;
    const cwd = openCwd(state) ?? state.info?.defaultCwd ?? '';
    const sessionId = state.route.view === 'session' ? state.route.id : '';
    const tasks = state.tasks[sessionId];
    if (
      !switched &&
      !force &&
      lastInput !== null &&
      lastInput.transcript === transcript &&
      lastInput.summary === summary &&
      lastInput.cwd === cwd &&
      lastInput.tasks === tasks
    ) {
      if (replayDone) {
        opening = false;
        toBottom();
      }
      return;
    }
    mode = key;
    lastInput = { transcript, summary, cwd, tasks };
    inner.hidden = false;
    home.hidden = true;
    let jump = switched || opening;
    if (replayDone) {
      opening = false;
    }
    if (switched) {
      windowKey = null;
      streamed.clear();
      workingKey = null;
      resetReconcile(items);
    }
    const live = summary !== undefined && summary.status !== 'failed';
    const liveTasks = new Set((tasks ?? []).map((task) => task.taskId));
    const ctx = {
      cwd,
      live,
      items: transcript.items,
      liveTasks,
      /** @type {(uuid: string, index: number, label: string) => void} */
      openImage: (uuid, index, label) => actions.openImage(sessionId, uuid, index, label),
      /** @type {(uuid: string) => Promise<void>} */
      fork: (uuid) => actions.fork(sessionId, uuid),
      writeShellCommand: actions.writeShellCommand,
    };
    divider.hidden = !transcript.trimmed;
    const visible = visibleKeys(transcript.order);
    earlier.hidden = windowStart === 0;
    if (windowStart > 0) {
      setChildren(earlier, `Show earlier messages (${windowStart} hidden)`);
    }
    const lastTurn = transcript.order.findLast(
      (itemKey) => transcript.items[itemKey].kind === 'turn',
    );
    const userKey = transcript.order.findLast((itemKey) =>
      ['user', 'shell'].includes(transcript.items[itemKey].kind),
    );
    const ended = turnEnded(transcript, userKey);
    const last = transcript.items[transcript.order[transcript.order.length - 1]];
    const streaming = last?.kind === 'text' && last.streaming;
    // Read before this render changes anything, so it is where the reader left the view
    jump = followsTurn(userKey, streaming) || jump;
    inTurn = !ended;
    const background = summary?.status === 'background' ? summary.backgroundTasks : 0;
    /** @param {string} itemKey */
    const backgroundOf = (itemKey) => (itemKey === lastTurn ? background : 0);
    reconcile(
      items,
      visible,
      (itemKey) => signatureOf(transcript, itemKey, backgroundOf(itemKey), live, liveTasks),
      (itemKey, previous) =>
        renderItem(transcript.items[itemKey], ctx, backgroundOf(itemKey), previous),
    );
    scheduleStreamingRender(transcript);
    showWorking(summary, streaming);

    const grew = transcript.order.length !== renderedLength || (last?.rev ?? 0) !== renderedRev;
    renderedLength = transcript.order.length;
    renderedRev = last?.rev ?? 0;
    if (jump) {
      toBottom();
    } else if (grew && !nearBottom()) {
      pill.hidden = false;
    }
  }

  return {
    el: root,
    /** @param {AppState} state */
    update(state) {
      renderFrom(state, false);
    },
  };
}
