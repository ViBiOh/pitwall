import { COMPACT_COMMAND, FRAME_FLUSH_FALLBACK_MS, HTTP_NOT_FOUND } from './constants.js';
import { stillNeedsNotice } from './lib/attention.js';
import { SIGNED_OUT, TOKEN_KEY, createAuth } from './lib/auth.js';
import { chromeOf } from './lib/chrome.js';
import { resultText } from './lib/cleanup.js';
import { createConnector } from './lib/connector.js';
import { createDrafts } from './lib/drafts.js';
import { createFeed } from './lib/feed.js';
import { createModeActions } from './lib/mode-actions.js';
import { createPastLoader } from './lib/past-loader.js';
import { createPreferences } from './lib/preferences.js';
import { FOLDED_KEY, parseFolded } from './lib/projects.js';
import { SIDEBAR_WIDTH_KEY, parseSidebarWidth } from './lib/sidebar-width.js';
import { parseRoute } from './lib/route.js';
import {
  cleanupCap,
  enteredUnstarted,
  goneUnstarted,
  isUnstarted,
  leftUnstarted,
  newSessionCwd,
  openSummary,
  unstartedIds,
} from './lib/selectors.js';
import { createSessionActions } from './lib/session-actions.js';
import { createStore, initialState, reducer } from './lib/store.js';
import { createStreamController } from './lib/stream-controller.js';
import { THEME_KEY, currentTheme } from './lib/theme.js';
import { createToaster } from './lib/toaster.js';
import { transcriptFromEvents } from './lib/transcript.js';
import { ApiError, createApi, explain } from './net/api.js';
import { openStream } from './net/stream.js';
import { createApp } from './ui/app.js';
import { setCopySuccessHandler } from './ui/copy-button.js';
import {
  closeStaleNotifications,
  initialNotifyState,
  showNotification,
  toggleNotify,
  updateChrome,
} from './ui/notify.js';
import { installKeyboard } from './ui/keyboard.js';
import { createThemeEffects } from './ui/theme-effects.js';

/** @typedef {import('../../protocol.js').McpServerView} McpServerView */

const MODE_KEY = 'pitwall.mode';
const LAST_CWD_KEY = 'pitwall.lastCwd';
const NAME_KEY = 'pitwall.name';
// Where the text of a new session waits while no session holds it
const NEW_SESSION_DRAFT = 'new';
const RECENTLY_ACTIVE = 'This session was active in the last 2 minutes, maybe in a terminal.';
// The reducer also unfolds a project on its own, so the folded list is saved on every change of the store
let savedFolded = '[]';

const store = createStore(reducer, initialState);
const dispatch = store.dispatch;
const doFetch = window.fetch.bind(window);

// Reading the storage global itself can throw (blocked cookies), so every access stays inside the guarded wrapper.
const prefs = createPreferences({
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: (key) => localStorage.removeItem(key),
});
const sessionPrefs = createPreferences({
  getItem: (key) => sessionStorage.getItem(key),
  setItem: (key, value) => sessionStorage.setItem(key, value),
  removeItem: (key) => sessionStorage.removeItem(key),
});

const auth = createAuth({ prefs, redeem: (code) => api.login(code) });
const api = createApi({
  fetch: doFetch,
  getToken: auth.token,
  onUnauthorized: handleUnauthorized,
});

const timers = {
  setTimeout: (/** @type {() => void} */ callback, /** @type {number} */ millis) =>
    setTimeout(callback, millis),
  clearTimeout: (/** @type {ReturnType<typeof setTimeout>} */ handle) => clearTimeout(handle),
};
const toast = createToaster({ dispatch, timers });
const drafts = createDrafts({
  prefs: sessionPrefs,
  getDrafts: () => store.getState().drafts,
  timers,
});
const theme = createThemeEffects({
  root: document.documentElement,
  doc: document,
  getState: store.getState,
  dispatch,
  timers,
  random: Math.random,
});

/** @param {string} hash */
function navigate(hash) {
  if (location.hash === hash) {
    syncRoute();
    return;
  }
  location.hash = hash;
}

/** @returns {string|null} */
function openSessionId() {
  const { route } = store.getState();
  return route.view === 'session' ? route.id : null;
}

/** @param {string} sessionId */
async function loadHistory(sessionId) {
  dispatch({ type: 'history/loading', sessionId });
  try {
    const data = await api.historyOf(sessionId);
    dispatch({
      type: 'history/loaded',
      sessionId,
      value: transcriptFromEvents(sessionId, data.events, data.trimmed, data.session.cwd),
    });
  } catch (err) {
    const message =
      err instanceof ApiError && err.status === HTTP_NOT_FOUND ? 'Session not found' : explain(err);
    dispatch({ type: 'history/loaded', sessionId, value: { error: message } });
  }
}

function ensureRouteData() {
  const state = store.getState();
  const { route } = state;
  if (route.view !== 'session' || state.snapshot !== 'seen') {
    return;
  }
  const live = state.sessions.some((session) => session.id === route.id);
  if (!live && !state.history[route.id]) {
    loadHistory(route.id);
  }
}

const pastLoader = createPastLoader({
  history: (offset, limit, cwd, archived) => api.history(offset, limit, cwd, archived),
  getState: store.getState,
  dispatch,
  onError: (err) => toast(explain(err)),
});

const streams = createStreamController({
  getState: store.getState,
  dispatch,
  open: (options) =>
    openStream({
      ...options,
      fetch: doFetch,
      getToken: auth.token,
      onError: (error) =>
        console.error('stream error', error instanceof Error ? error.message : ''),
    }),
  flushFeed: () => feed.flush(),
  onFrame: (frame) => feed.handleFrame(frame),
  onUnauthorized: handleUnauthorized,
});

function handleUnauthorized() {
  if (store.getState().boot === 'ready') {
    signOut(SIGNED_OUT);
  }
}

/** @param {string|null} message why the login screen comes up, null after a deliberate sign out */
function signOut(message) {
  streams.reset();
  feed.reset();
  pastLoader.cancel();
  auth.signOut();
  dispatch({ type: 'app/reset', error: message });
}

/** @param {import('../../protocol.js').SessionSummary} created */
function adoptSession(created) {
  const state = store.getState();
  dispatch({
    type: 'stream/sessions',
    sessions: [created, ...state.sessions.filter((session) => session.id !== created.id)],
  });
  rememberDirectory(created.cwd);
  navigate(`#/s/${created.id}`);
}

/** @type {Set<string>} the sessions a send is on its way to */
const sendingTo = new Set();

/**
 * Leaving a session nothing was sent to closes it, so the text written there waits for the next
 * new session.
 * @param {string} sessionId
 */
function closeLeftUnstarted(sessionId) {
  dispatch({ type: 'draft/moved', from: sessionId, to: NEW_SESSION_DRAFT });
  // A failed close is left to the server, which closes a session no tab follows
  api.closeUnstarted(sessionId).catch(() => {});
}

/**
 * A session left while a send is on its way to it stays as it is until the send ends, as the text
 * carried to the next new session would be a message already sent.
 * @param {import('./lib/store.js').Route} next
 */
function carryNewDraft(next) {
  const state = store.getState();
  const left = leftUnstarted(state, next);
  const closing = left !== null && !sendingTo.has(left) ? left : null;
  const entered = enteredUnstarted(state, next);
  if (closing !== null) {
    closeLeftUnstarted(closing);
  }
  if (entered !== null && !state.drafts[entered]) {
    dispatch({ type: 'draft/moved', from: NEW_SESSION_DRAFT, to: entered });
  }
  if (closing !== null || entered !== null) {
    drafts.save();
  }
}

/**
 * A failed send leaves its session with nothing sent to it, so one left meanwhile closes as any other.
 * @param {string} sessionId
 */
function closeIfLeftUnstarted(sessionId) {
  const state = store.getState();
  const onScreen = state.route.view === 'session' && state.route.id === sessionId;
  if (!onScreen && isUnstarted(state, sessionId)) {
    closeLeftUnstarted(sessionId);
    drafts.save();
  }
}

/** @type {Set<string>} the sessions nothing was sent to in the last list */
let lastUnstarted = new Set();

/** @returns {boolean} whether the page left the session on screen, which is gone */
function leaveGoneUnstarted() {
  const state = store.getState();
  const gone = goneUnstarted(state, lastUnstarted);
  lastUnstarted = unstartedIds(state);
  if (gone && state.route.view === 'session') {
    dispatch({ type: 'draft/moved', from: state.route.id, to: NEW_SESSION_DRAFT });
    drafts.save();
    navigate('#/');
  }
  return gone;
}

/** @param {string} cwd */
function rememberDirectory(cwd) {
  dispatch({ type: 'lastCwd/changed', cwd });
  prefs.write(LAST_CWD_KEY, cwd);
}

/** @param {import('../../protocol.js').PermissionMode} mode */
function rememberMode(mode) {
  dispatch({ type: 'draftMode/changed', mode });
  prefs.write(MODE_KEY, mode);
}

/** @param {string[]} sessionIds sessions that no longer exist */
function forgetSessions(sessionIds) {
  for (const sessionId of sessionIds) {
    dispatch({ type: 'history/invalidate', sessionId });
  }
  dispatch({ type: 'draft/dropped', keys: sessionIds });
  app.forgetDrafts(sessionIds);
  drafts.save();
  const open = openSessionId();
  if (open !== null && sessionIds.includes(open)) {
    navigate('#/');
  }
}

async function refreshInfo() {
  try {
    dispatch({ type: 'info/refreshed', info: await api.info() });
  } catch {
    // A stale project list is harmless: the server validates every directory it is given.
  }
}

const feed = createFeed({
  getState: store.getState,
  dispatch,
  schedule(flush) {
    requestAnimationFrame(flush);
    setTimeout(flush, FRAME_FLUSH_FALLBACK_MS);
  },
  followedSession: streams.session,
  markGone: streams.markGone,
  openSessionId,
  isHidden: () => document.hidden,
  announce: (text) => app.announce(text),
  notify: (item) => showNotification(item, () => navigate(`#/s/${item.sessionId}`)),
  afterSessions() {
    if (leaveGoneUnstarted()) {
      return;
    }
    streams.sync();
    ensureRouteData();
  },
  loadPast: () => pastLoader.load(false),
  afterGone: ensureRouteData,
});

const modeActions = createModeActions({
  applyToSession: (sessionId, mode) => api.setMode(sessionId, mode),
  remember: rememberMode,
  fail: (err) => toast(explain(err)),
});

const sessionActions = createSessionActions({
  api,
  getState: store.getState,
  adopt: adoptSession,
  navigate,
  fail: (err) => toast(explain(err)),
});

/**
 * Applies the refreshed server list a call answers with, so the panel does not wait for the next frame.
 * @template {{servers: McpServerView[]}} T
 * @param {string} sessionId
 * @param {() => Promise<T>} call
 * @returns {Promise<{ok: true, result: T}|{ok: false, code: string, message: string}>}
 */
async function mcpCall(sessionId, call) {
  try {
    const result = await call();
    dispatch({ type: 'stream/mcp', sessionId, servers: result.servers });
    return { ok: true, result };
  } catch (err) {
    return {
      ok: false,
      code: err instanceof ApiError ? err.code : 'unknown',
      message: explain(err),
    };
  }
}

/** @type {import('./ui/app.js').Actions} */
const actions = {
  async newSession() {
    try {
      await sessionActions.start(newSessionCwd(store.getState()));
    } catch (err) {
      toast(explain(err));
    }
  },
  async startIn(path) {
    try {
      await sessionActions.start(path);
    } catch (err) {
      return explain(err);
    }
    dispatch({ type: 'ui/picker', open: false });
    return null;
  },
  setFilter(cwd) {
    dispatch({ type: 'filter/changed', cwd });
    pastLoader.load(false);
  },
  notify: toast,
  setShowArchived(show) {
    dispatch({ type: 'archived/changed', show });
    pastLoader.load(false);
  },
  async archiveSession(item, archived, force = false) {
    try {
      await api.archiveSession(item.id, archived, force);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'recently_active') {
        toast(RECENTLY_ACTIVE, { forceId: item.id });
      } else {
        toast(explain(err));
      }
      pastLoader.load(false);
      return;
    }
    pastLoader.load(false);
    if (archived) {
      toast('Session archived', { undoId: item.id });
    } else {
      toast('Session restored');
    }
  },
  async forceArchive(sessionId) {
    const item = store.getState().past.items.find((candidate) => candidate.id === sessionId);
    if (item !== undefined) {
      await actions.archiveSession(item, true, true);
    }
  },
  async undoArchive(sessionId) {
    try {
      await api.archiveSession(sessionId, false);
      toast('Session restored');
    } catch (err) {
      toast(explain(err));
    }
    pastLoader.load(false);
  },
  askDelete: (item) =>
    dispatch({
      type: 'ui/dialog',
      dialog: { kind: 'delete', id: item.id, title: item.title, cwd: item.cwd },
    }),
  async deleteSession(sessionId, force) {
    const live = store.getState().sessions.some((session) => session.id === sessionId);
    if (live) {
      try {
        await api.close(sessionId);
      } catch (err) {
        return { recent: false, message: explain(err) };
      }
    }
    try {
      // A session closed a moment ago always reads as recently active
      await api.deleteSession(sessionId, force || live);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'recently_active') {
        return { recent: true, message: RECENTLY_ACTIVE };
      }
      if (!(err instanceof ApiError && err.status === HTTP_NOT_FOUND)) {
        return { recent: false, message: explain(err) };
      }
    }
    dispatch({ type: 'ui/dialog', dialog: null });
    forgetSessions([sessionId]);
    pastLoader.load(false);
    refreshInfo();
    toast('Session deleted');
    return null;
  },
  openCleanup: (cwd) => dispatch({ type: 'ui/dialog', dialog: { kind: 'cleanup', cwd } }),
  openImage: (sessionId, uuid, index, label) =>
    dispatch({ type: 'ui/dialog', dialog: { kind: 'image', sessionId, uuid, index, label } }),
  async loadImage(sessionId, uuid, index) {
    try {
      return await api.image(sessionId, uuid, index);
    } catch (err) {
      return err instanceof ApiError && err.status === HTTP_NOT_FOUND
        ? 'This image is no longer in the transcript.'
        : explain(err);
    }
  },
  closeDialog: () => dispatch({ type: 'ui/dialog', dialog: null }),
  async previewCleanup(body) {
    try {
      const { count } = await api.cleanup(body);
      return { count };
    } catch (err) {
      return { error: explain(err) };
    }
  },
  async runCleanup(body) {
    let result;
    try {
      result = await api.cleanup(body);
    } catch (err) {
      return explain(err);
    }
    dispatch({ type: 'ui/dialog', dialog: null });
    if (body.action === 'delete') {
      forgetSessions(result.ids);
    }
    pastLoader.load(false);
    refreshInfo();
    toast(resultText(body.action, result.count, cleanupCap(store.getState())));
    return null;
  },
  openSession: (sessionId) => navigate(`#/s/${sessionId}`),
  loadMore: () => pastLoader.load(true),
  retryStream: streams.restart,
  retryHistory(sessionId) {
    dispatch({ type: 'history/invalidate', sessionId });
    loadHistory(sessionId);
  },
  async send(text, attachments, options) {
    const target = options?.target;
    if (target !== undefined) {
      sendingTo.add(target);
    }
    const sent = await sessionActions.send(text, attachments, options);
    if (target !== undefined) {
      sendingTo.delete(target);
      if (!sent) {
        closeIfLeftUnstarted(target);
      }
    }
    // A command is not a prompt, so it never calls the theme
    if (sent && !options?.shell) {
      theme.answerWake(text);
    }
    return sent;
  },
  async interrupt() {
    const sessionId = openSessionId();
    if (sessionId === null) {
      return;
    }
    try {
      await api.interrupt(sessionId);
    } catch (err) {
      toast(explain(err));
    }
  },
  async stopTask(sessionId, taskId) {
    try {
      await api.stopTask(sessionId, taskId);
      return true;
    } catch (err) {
      toast(explain(err));
      return false;
    }
  },
  ...modeActions,
  async setModel(sessionId, model) {
    try {
      return await api.setModel(sessionId, model);
    } catch (err) {
      toast(explain(err));
      return null;
    }
  },
  async setEffort(sessionId, effort) {
    try {
      return await api.setEffort(sessionId, effort);
    } catch (err) {
      toast(explain(err));
      return null;
    }
  },
  async decide(sessionId, requestId, body) {
    try {
      await api.decide(sessionId, requestId, body);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === HTTP_NOT_FOUND) {
        return true;
      }
      toast(explain(err));
      return false;
    }
  },
  async resume(sessionId) {
    const session = await sessionActions.resume(sessionId);
    if (session !== null) {
      dispatch({ type: 'history/invalidate', sessionId });
      dispatch({ type: 'stream/gone', sessionId });
      streams.restart();
    }
  },
  async confirm(message) {
    return window.confirm(message);
  },
  async fork(sessionId, upToMessageId) {
    let forked;
    try {
      forked = await api.fork(sessionId, upToMessageId);
    } catch (err) {
      toast(explain(err));
      return;
    }
    await actions.resume(forked.sessionId);
  },
  async closeSession(sessionId) {
    try {
      await api.close(sessionId);
      if (openSessionId() === sessionId) {
        navigate('#/');
      }
    } catch (err) {
      toast(explain(err));
    }
  },
  setTheme(name) {
    prefs.write(THEME_KEY, name);
    theme.show(name);
  },
  toggleFold(cwd) {
    const { folded } = store.getState();
    dispatch({
      type: 'folded/changed',
      folded: folded.includes(cwd) ? folded.filter((other) => other !== cwd) : [...folded, cwd],
    });
  },
  resizeSidebar: (width) => dispatch({ type: 'sidebar/resized', width }),
  saveSidebarWidth: () => prefs.write(SIDEBAR_WIDTH_KEY, String(store.getState().sidebarWidth)),
  async toggleNotify() {
    dispatch({
      type: 'notify/changed',
      value: await toggleNotify(store.getState().notify, prefs),
    });
  },
  setDrawer: (open) => dispatch({ type: 'ui/drawer', open }),
  setHelp: (open) => dispatch({ type: 'ui/help', open }),
  setPopover: (popover) => dispatch({ type: 'ui/popover', popover }),
  async loadSkills(sessionId) {
    try {
      const { skills } = await api.skills(sessionId);
      dispatch({ type: 'skills/loaded', sessionId, skills });
      return skills;
    } catch (err) {
      return explain(err);
    }
  },
  startRename(sessionId) {
    dispatch({ type: 'ui/rename', sessionId });
    navigate(`#/s/${sessionId}`);
  },
  endRename: () => dispatch({ type: 'ui/rename', sessionId: null }),
  async renameSession(sessionId, title) {
    try {
      await api.renameSession(sessionId, title);
    } catch (err) {
      return explain(err);
    }
    dispatch({ type: 'ui/rename', sessionId: null });
    if (!store.getState().sessions.some((session) => session.id === sessionId)) {
      pastLoader.load(false);
    }
    return null;
  },
  async compact(sessionId) {
    dispatch({ type: 'ui/popover', popover: null });
    try {
      await api.send(sessionId, COMPACT_COMMAND, []);
    } catch (err) {
      toast(explain(err));
    }
  },
  setActivity(open) {
    dispatch({ type: 'ui/activity', open });
    streams.sync();
  },
  setSwitcher: (open) => dispatch({ type: 'ui/switcher', open }),
  setPicker(open) {
    dispatch({ type: 'ui/picker', open });
    if (open) {
      refreshInfo();
    }
  },
  changeDraft(key, text) {
    dispatch({ type: 'draft/changed', key, text });
    drafts.changed();
  },
  login: (value) => connector.connect(value),
  signOut: () => signOut(null),
  reload: () => location.reload(),
  reconnectMcp: (sessionId, name) => mcpCall(sessionId, () => api.reconnectMcp(sessionId, name)),
  setMcpEnabled: (sessionId, name, enabled) =>
    mcpCall(sessionId, () => api.setMcpEnabled(sessionId, name, enabled)),
  startMcpAuth: (sessionId, name) => mcpCall(sessionId, () => api.startMcpAuth(sessionId, name)),
  finishMcpAuth: (sessionId, name, url) =>
    mcpCall(sessionId, () => api.completeMcpAuth(sessionId, name, url)),
  signOutMcp: (sessionId, name) => mcpCall(sessionId, () => api.signOutMcp(sessionId, name)),
};

const app = createApp({
  store,
  actions,
  root: /** @type {HTMLElement} */ (document.getElementById('app')),
});
setCopySuccessHandler(() => app.announce('Copied'));

/** @param {import('../../protocol.js').ServerInfo} info */
function start(info) {
  dispatch({ type: 'info/loaded', info, preferredMode: prefs.read(MODE_KEY) });
  dispatch({ type: 'lastCwd/changed', cwd: prefs.read(LAST_CWD_KEY) });
  prefs.write(NAME_KEY, info.name);
  dispatch({ type: 'draft/restore', drafts: drafts.load() });
  dispatch({ type: 'notify/changed', value: initialNotifyState(prefs) });
  dispatch({ type: 'boot/ready' });
  syncRoute();
}

const connector = createConnector({
  auth,
  loadInfo: () => api.info(),
  onReady: start,
  onLogin: (error) => dispatch({ type: 'boot/login', error }),
});

function syncRoute() {
  const route = parseRoute(location.hash);
  carryNewDraft(route);
  dispatch({ type: 'route/changed', route });
  streams.sync();
  ensureRouteData();
}

function retryRefusedStream() {
  if (store.getState().connection === 'refused' && !document.hidden) {
    streams.restart();
  }
}

function closeResolvedNotifications() {
  const state = store.getState();
  closeStaleNotifications((sessionId, kind) => stillNeedsNotice(state, sessionId, kind));
}

function clearSeenAttention() {
  const sessionId = openSessionId();
  if (sessionId !== null && !document.hidden && store.getState().attention.includes(sessionId)) {
    dispatch({ type: 'attention/clear', sessionId });
  }
}

/** @param {StorageEvent} event */
function followOtherTabs(event) {
  if (event.key === THEME_KEY) {
    theme.show(event.newValue);
    return;
  }
  if (event.key === FOLDED_KEY) {
    const folded = parseFolded(event.newValue);
    savedFolded = JSON.stringify(folded);
    dispatch({ type: 'folded/changed', folded });
    return;
  }
  if (event.key === SIDEBAR_WIDTH_KEY) {
    dispatch({ type: 'sidebar/resized', width: parseSidebarWidth(event.newValue) });
    return;
  }
  if (event.key !== null && event.key !== TOKEN_KEY) {
    return;
  }
  const change = auth.sync();
  const ready = store.getState().boot === 'ready';
  if (change === 'removed' && ready) {
    signOut(SIGNED_OUT);
  } else if (change === 'changed' && ready) {
    streams.restart();
  } else if (change === 'changed') {
    connector.connect(null);
  }
}

function saveFolded() {
  const text = JSON.stringify(store.getState().folded);
  if (text !== savedFolded) {
    savedFolded = text;
    prefs.write(FOLDED_KEY, text);
  }
}

function syncChrome() {
  const state = store.getState();
  const { route } = state;
  let sessionTitle = null;
  if (route.view === 'session') {
    sessionTitle =
      openSummary(state)?.title ??
      state.past.items.find((item) => item.id === route.id)?.title ??
      null;
  }
  const busy = state.sessions.filter(
    (session) => session.status === 'running' || session.status === 'background',
  );
  updateChrome(
    chromeOf({
      attention: state.attention.length,
      busy: busy.length,
      name: currentTheme(state).productName ?? state.info?.name ?? 'pitwall',
      sessionTitle,
    }),
  );
}

function boot() {
  const link = /^#login=([^&]+)/.exec(location.hash);
  if (link) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  dispatch({ type: 'name/restored', name: prefs.read(NAME_KEY) });
  theme.show(prefs.read(THEME_KEY));
  const folded = parseFolded(prefs.read(FOLDED_KEY));
  savedFolded = JSON.stringify(folded);
  dispatch({ type: 'folded/changed', folded });
  dispatch({ type: 'sidebar/resized', width: parseSidebarWidth(prefs.read(SIDEBAR_WIDTH_KEY)) });
  app.start();
  installKeyboard({ getContext: app.keyContext, onCommand: app.handle });
  window.addEventListener('hashchange', syncRoute);
  window.addEventListener('storage', followOtherTabs);
  window.addEventListener('pagehide', drafts.save);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      drafts.save();
    }
  });
  document.addEventListener('visibilitychange', clearSeenAttention);
  document.addEventListener('visibilitychange', retryRefusedStream);
  window.addEventListener('focus', retryRefusedStream);
  store.subscribe(() => {
    clearSeenAttention();
    closeResolvedNotifications();
    saveFolded();
    syncChrome();
    theme.syncColor();
  });
  connector.connect(link ? link[1] : null);
}

boot();
