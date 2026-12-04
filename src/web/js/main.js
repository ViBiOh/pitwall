import {
  COMPACT_COMMAND,
  DRAFT_SAVE_MS,
  FRAME_FLUSH_FALLBACK_MS,
  HTTP_NOT_FOUND,
  TOAST_MS,
  UNDO_MS,
  WAKE_EFFECT_MS,
} from './constants.js';
import { SIGNED_OUT, TOKEN_KEY, createAuth } from './lib/auth.js';
import { chromeOf } from './lib/chrome.js';
import { resultText } from './lib/cleanup.js';
import { createConnector } from './lib/connector.js';
import { createFeed } from './lib/feed.js';
import { createModeActions } from './lib/mode-actions.js';
import { createPastLoader } from './lib/past-loader.js';
import { createPreferences } from './lib/preferences.js';
import { parseRoute } from './lib/route.js';
import { cleanupCap, needsNewStream, newSessionCwd } from './lib/selectors.js';
import { createSessionActions } from './lib/session-actions.js';
import { createStore, initialState, reducer } from './lib/store.js';
import { DEFAULT_THEME, THEME_KEY, currentTheme, isWakeCall, pickReply } from './lib/theme.js';
import { transcriptFromEvents } from './lib/transcript.js';
import { ApiError, createApi, explain } from './net/api.js';
import { openStream } from './net/stream.js';
import { createApp } from './ui/app.js';
import { initialNotifyState, showNotification, toggleNotify, updateChrome } from './ui/notify.js';
import { installKeyboard } from './ui/shortcuts.js';

/** @typedef {import('./net/stream.js').StreamState} StreamState */
/** @typedef {import('../../protocol.js').McpServerView} McpServerView */

const DRAFTS_KEY = 'pitwall.drafts';
const MODE_KEY = 'pitwall.mode';
const LAST_CWD_KEY = 'pitwall.lastCwd';
const NAME_KEY = 'pitwall.name';
const RECENTLY_ACTIVE = 'This session was active in the last 2 minutes, maybe in a terminal.';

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

/** @type {{close: () => void}|null} */
let stream = null;
/** @type {string|null} */
let streamSession = null;
let streamTrace = false;
let streamGone = false;
let streamGeneration = 0;
/** @type {ReturnType<typeof setTimeout>|null} */
let draftTimer = null;
/** @type {ReturnType<typeof setTimeout>|null} */
let toastTimer = null;

/**
 * @param {string} message
 * @param {{undoId?: string, forceId?: string}} [offer] a session the toast offers to unarchive or to archive anyway
 */
function toast(message, offer = {}) {
  dispatch({ type: 'ui/toast', message, ...offer });
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
  }
  const lasting = offer.undoId !== undefined || offer.forceId !== undefined;
  toastTimer = setTimeout(
    () => dispatch({ type: 'ui/toast', message: null }),
    lasting ? UNDO_MS : TOAST_MS,
  );
}

/** @type {ReturnType<typeof setTimeout>|null} */
let wakeTimer = null;

/** @param {string} text a prompt that went out */
function answerWakeCall(text) {
  const theme = currentTheme(store.getState());
  if (!isWakeCall(theme, text)) {
    return;
  }
  const root = document.documentElement;
  // Removing the attribute first restarts the animation of a call made while one still plays
  delete root.dataset.summoned;
  void root.offsetWidth;
  root.dataset.summoned = '';
  if (wakeTimer !== null) {
    clearTimeout(wakeTimer);
  }
  wakeTimer = setTimeout(() => {
    delete root.dataset.summoned;
    dispatch({ type: 'ui/wake', reply: null });
    wakeTimer = null;
  }, WAKE_EFFECT_MS);
  dispatch({ type: 'ui/wake', reply: pickReply(theme, Math.random()) ?? '' });
}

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

function wantsTrace() {
  const state = store.getState();
  const wanted = openSessionId();
  return (
    state.ui.activityOpen &&
    wanted !== null &&
    state.sessions.some((session) => session.id === wanted)
  );
}

function syncStream() {
  const wanted = openSessionId();
  const trace = wantsTrace();
  const current = {
    open: stream !== null,
    sessionId: streamSession,
    trace: streamTrace,
    gone: streamGone,
  };
  const liveIds = store.getState().sessions.map((session) => session.id);
  if (!needsNewStream(current, { sessionId: wanted, trace }, liveIds)) {
    return;
  }
  feed.flush();
  stream?.close();
  streamSession = wanted;
  streamTrace = trace;
  streamGone = false;
  streamGeneration += 1;
  const generation = streamGeneration;
  stream = openStream({
    fetch: doFetch,
    getToken: auth.token,
    sessionId: wanted,
    trace,
    lastEventId: wanted === null ? null : (store.getState().lastEventIds[wanted] ?? null),
    onFrame: (frame) => {
      if (generation === streamGeneration) {
        feed.handleFrame(frame);
      }
    },
    onState: (state) => {
      if (generation === streamGeneration) {
        handleStreamState(state);
      }
    },
    onError: (error) => console.error('stream error', error instanceof Error ? error.message : ''),
  });
}

function restartStream() {
  stream?.close();
  stream = null;
  syncStream();
}

/** @param {StreamState} state */
function handleStreamState(state) {
  if (state === 'unauthorized') {
    handleUnauthorized();
    return;
  }
  dispatch({ type: 'stream/state', state });
}

function handleUnauthorized() {
  if (store.getState().boot === 'ready') {
    signOut(SIGNED_OUT);
  }
}

/** @param {string|null} message why the login screen comes up, null after a deliberate sign out */
function signOut(message) {
  stream?.close();
  stream = null;
  streamSession = null;
  streamTrace = false;
  streamGone = false;
  streamGeneration += 1;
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
  dispatch({ type: 'draftCwd/changed', cwd: null });
  rememberDirectory(created.cwd);
  navigate(`#/s/${created.id}`);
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
  saveDrafts();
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
  followedSession: () => streamSession,
  markGone: () => {
    streamGone = true;
  },
  openSessionId,
  isHidden: () => document.hidden,
  announce: (text) => app.announce(text),
  notify: (item) => showNotification(item, () => navigate(`#/s/${item.sessionId}`)),
  afterSessions() {
    syncStream();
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
  newSession() {
    dispatch({ type: 'draftCwd/changed', cwd: newSessionCwd(store.getState()) });
    navigate('#/new');
  },
  async startIn(path) {
    try {
      await api.history(0, 1, path);
    } catch (err) {
      return explain(err);
    }
    dispatch({ type: 'draftCwd/changed', cwd: path });
    dispatch({ type: 'ui/picker', open: false });
    navigate('#/new');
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
    try {
      await api.deleteSession(sessionId, force);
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
  retryStream: restartStream,
  retryHistory(sessionId) {
    dispatch({ type: 'history/invalidate', sessionId });
    loadHistory(sessionId);
  },
  async send(text, images, options) {
    const sent = await sessionActions.send(text, images, options);
    // A command is not a prompt, so it never calls the theme
    if (sent && !options?.shell) {
      answerWakeCall(text);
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
  ...modeActions,
  async setModel(sessionId, model) {
    try {
      return (await api.setModel(sessionId, model)).model;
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
      restartStream();
    }
  },
  async closeSession(sessionId) {
    try {
      await api.close(sessionId);
      navigate('#/');
    } catch (err) {
      toast(explain(err));
    }
  },
  setTheme(theme) {
    prefs.write(THEME_KEY, theme);
    showTheme(theme);
  },
  async toggleNotify() {
    dispatch({
      type: 'notify/changed',
      value: await toggleNotify(store.getState().notify, prefs),
    });
  },
  setDrawer: (open) => dispatch({ type: 'ui/drawer', open }),
  setHelp: (open) => dispatch({ type: 'ui/help', open }),
  setTasks: (open) => dispatch({ type: 'ui/tasks', open }),
  setMcp: (open) => dispatch({ type: 'ui/mcp', open }),
  setSkills: (open) => dispatch({ type: 'ui/skills', open }),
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
  setTerminal: (open) => dispatch({ type: 'ui/terminal', open }),
  setCompact: (open) => dispatch({ type: 'ui/compact', open }),
  async compact(sessionId) {
    dispatch({ type: 'ui/compact', open: false });
    try {
      await api.send(sessionId, COMPACT_COMMAND, []);
    } catch (err) {
      toast(explain(err));
    }
  },
  setActivity(open) {
    dispatch({ type: 'ui/activity', open });
    syncStream();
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
    if (draftTimer !== null) {
      clearTimeout(draftTimer);
    }
    draftTimer = setTimeout(saveDrafts, DRAFT_SAVE_MS);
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
};

const app = createApp({
  store,
  actions,
  root: /** @type {HTMLElement} */ (document.getElementById('app')),
});

function saveDrafts() {
  if (draftTimer !== null) {
    clearTimeout(draftTimer);
    draftTimer = null;
  }
  const drafts = Object.fromEntries(
    Object.entries(store.getState().drafts).filter(([, text]) => text !== ''),
  );
  sessionPrefs.write(DRAFTS_KEY, JSON.stringify(drafts));
}

/** @returns {Record<string, string>} */
function loadDrafts() {
  try {
    const parsed = JSON.parse(sessionPrefs.read(DRAFTS_KEY) ?? '{}');
    return Object.fromEntries(
      Object.entries(parsed).filter(([, text]) => typeof text === 'string'),
    );
  } catch {
    return {};
  }
}

/** @param {import('../../protocol.js').ServerInfo} info */
function start(info) {
  dispatch({ type: 'info/loaded', info, preferredMode: prefs.read(MODE_KEY) });
  dispatch({ type: 'lastCwd/changed', cwd: prefs.read(LAST_CWD_KEY) });
  prefs.write(NAME_KEY, info.name);
  dispatch({ type: 'draft/restore', drafts: loadDrafts() });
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
  dispatch({ type: 'route/changed', route: parseRoute(location.hash) });
  syncStream();
  ensureRouteData();
}

function retryRefusedStream() {
  if (store.getState().connection === 'refused' && !document.hidden) {
    restartStream();
  }
}

function clearSeenAttention() {
  const sessionId = openSessionId();
  if (sessionId !== null && !document.hidden && store.getState().attention.includes(sessionId)) {
    dispatch({ type: 'attention/clear', sessionId });
  }
}

/** @param {string|null} theme */
function showTheme(theme) {
  const shown = theme ?? DEFAULT_THEME.id;
  document.documentElement.dataset.theme = shown;
  dispatch({ type: 'theme/changed', theme: shown });
}

/** @type {string|null|undefined} */
let shownThemeColor;

// The theme colors arrive with the server info, after the theme itself is shown
function syncThemeColor() {
  const color = currentTheme(store.getState()).themeColor;
  if (color === shownThemeColor) {
    return;
  }
  shownThemeColor = color;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    if (meta instanceof HTMLMetaElement) {
      meta.dataset.base ??= meta.content;
      meta.content = color ?? meta.dataset.base ?? meta.content;
    }
  }
}

/** @param {StorageEvent} event */
function followOtherTabs(event) {
  if (event.key === THEME_KEY) {
    showTheme(event.newValue);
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
    restartStream();
  } else if (change === 'changed') {
    connector.connect(null);
  }
}

function syncChrome() {
  const state = store.getState();
  const { route } = state;
  let sessionTitle = null;
  if (route.view === 'session') {
    sessionTitle =
      state.sessions.find((session) => session.id === route.id)?.title ??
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
  showTheme(prefs.read(THEME_KEY));
  app.start();
  installKeyboard({ getContext: app.keyContext, onCommand: app.handle });
  window.addEventListener('hashchange', syncRoute);
  window.addEventListener('storage', followOtherTabs);
  window.addEventListener('pagehide', saveDrafts);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      saveDrafts();
    }
  });
  document.addEventListener('visibilitychange', clearSeenAttention);
  document.addEventListener('visibilitychange', retryRefusedStream);
  window.addEventListener('focus', retryRefusedStream);
  store.subscribe(() => {
    clearSeenAttention();
    syncChrome();
    syncThemeColor();
  });
  connector.connect(link ? link[1] : null);
}

boot();
