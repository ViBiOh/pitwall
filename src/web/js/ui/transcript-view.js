import {
  PIN_THRESHOLD_PX,
  STREAMING_RENDER_MS,
  TRANSCRIPT_RENDER_WINDOW,
  TRANSCRIPT_SHOW_EARLIER,
} from '../constants.js';
import { canFork, openCwd, openSessionId, openSummary, shownTranscript } from '../lib/selectors.js';
import { make, reconcile, resetReconcile, setChildren } from './dom.js';
import { createHome } from './home.js';
import { inBackground } from './tool-card.js';
import { renderItem } from './transcript-items.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../lib/transcript.js').Item} Item */
/** @typedef {import('../lib/transcript.js').Transcript} Transcript */

/**
 * @param {Item} item
 * @param {Record<string, Item>} items
 * @param {number} background tasks still running after this turn, for the latest turn line only
 * @param {boolean} live
 * @param {ReadonlySet<string>} liveTasks
 * @param {ReadonlyMap<string, boolean>} waiting
 * @returns {string}
 */
function signature(item, items, background, live, liveTasks, waiting) {
  if (item.kind === 'turn') {
    return `${item.rev}:${background}`;
  }
  if (item.kind === 'shell') {
    return `${item.rev}:${live}`;
  }
  if (item.kind === 'user') {
    return `${item.rev}:${waiting.get(item.uuid)}`;
  }
  if (item.kind !== 'tool') {
    return String(item.rev);
  }
  const children = item.children.map((key) => items[key]?.rev ?? 0).join(',');
  return `${item.rev}:${children}:${inBackground(item, liveTasks)}`;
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
 * @param {{newSession: () => void, openSession: (sessionId: string) => void, retryHistory: (sessionId: string) => void, openImage: (sessionId: string, uuid: string, index: number, label: string) => void, fork: (sessionId: string, upToMessageId: string) => Promise<void>, sendNow: (sessionId: string, uuid: string) => Promise<boolean>, writeShellCommand: (command: string) => void}} deps.actions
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
  const home = createHome({ actions });
  const pill = make(
    'button',
    { type: 'button', class: 'new-pill', hidden: true },
    'New messages ↓',
  );
  const scroller = make(
    'section',
    { class: 'transcript', 'aria-label': 'Conversation' },
    inner,
    home.el,
  );
  const root = make('div', { class: 'transcript-wrap' }, scroller, pill);

  let mode = '';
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
    home.el.hidden = view !== 'home';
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
   * @param {ReadonlyMap<string, boolean>} waiting
   * @returns {string}
   */
  function signatureOf(transcript, itemKey, background, live, liveTasks, waiting) {
    const item = transcript.items[itemKey];
    if (item.kind !== 'text' || !item.streaming) {
      streamed.delete(itemKey);
      return signature(item, transcript.items, background, live, liveTasks, waiting);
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
      home.reset();
    }
    if (route.view === 'home') {
      mode = 'home';
      showPlain('home');
      home.update(state);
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
    const sessionId = openSessionId(state) ?? '';
    const replayDone = opening && sessionId !== '' && state.replayed === sessionId;
    const cwd = openCwd(state) ?? state.info?.defaultCwd ?? '';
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
    home.el.hidden = true;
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
    const waiting = new Map(
      (summary?.waiting ?? []).map((message) => [message.uuid, message.canSendNow]),
    );
    const ctx = {
      cwd,
      live,
      items: transcript.items,
      liveTasks,
      waiting,
      /** @type {(uuid: string) => Promise<boolean>} */
      sendNow: (uuid) => actions.sendNow(sessionId, uuid),
      /** @type {(uuid: string, index: number, label: string) => void} */
      openImage: (uuid, index, label) => actions.openImage(sessionId, uuid, index, label),
      /** @type {((uuid: string) => Promise<void>) | null} */
      fork: canFork(state, summary) ? (uuid) => actions.fork(sessionId, uuid) : null,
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
      (itemKey) =>
        signatureOf(transcript, itemKey, backgroundOf(itemKey), live, liveTasks, waiting),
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
