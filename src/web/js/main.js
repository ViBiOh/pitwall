import { FRAME_FLUSH_FALLBACK_MS } from './constants.js';
import { createApiActions } from './lib/api-actions.js';
import { attempt } from './lib/attempt.js';
import { SIGNED_OUT, createAuth } from './lib/auth.js';
import { createConnector } from './lib/connector.js';
import { createDrafts } from './lib/drafts.js';
import { createFeed } from './lib/feed.js';
import { recentlyActiveMessage } from './lib/format.js';
import { createHistoryLoader } from './lib/history-loader.js';
import { createMcpActions } from './lib/mcp-actions.js';
import { createModeActions } from './lib/mode-actions.js';
import { createPageSync } from './lib/page-sync.js';
import { createPastActions } from './lib/past-actions.js';
import { createPastLoader } from './lib/past-loader.js';
import { createBrowserPreferences } from './lib/preferences.js';
import { parseRoute } from './lib/route.js';
import { newSessionCwd, openSessionId } from './lib/selectors.js';
import { createSessionActions } from './lib/session-actions.js';
import { createSettings } from './lib/settings.js';
import { STORAGE_KEYS } from './lib/storage-keys.js';
import { createStore, reducer } from './lib/store.js';
import { initialState } from './lib/state.js';
import { createStreamController } from './lib/stream-controller.js';
import { createToaster } from './lib/toaster.js';
import { createUnstarted } from './lib/unstarted.js';
import { createApi, explain } from './net/api.js';
import { REAL_TIMERS } from './net/real-timers.js';
import { openStream } from './net/stream.js';
import { createApp } from './ui/app.js';
import { setCopySuccessHandler } from './ui/copy-button.js';
import { installKeyboard } from './ui/keyboard.js';
import {
  closeStaleNotifications,
  initialNotifyState,
  showNotification,
  toggleNotify,
  updateChrome,
} from './ui/notify.js';
import { createThemeEffects } from './ui/theme-effects.js';

const store = createStore(reducer, initialState);
const dispatch = store.dispatch;
const doFetch = window.fetch.bind(window);

const prefs = createBrowserPreferences(() => localStorage);
const sessionPrefs = createBrowserPreferences(() => sessionStorage);

const auth = createAuth({ prefs, redeem: (code) => api.login(code) });
const api = createApi({
  fetch: doFetch,
  getToken: auth.token,
  onUnauthorized: handleUnauthorized,
  timers: REAL_TIMERS,
});

const toast = createToaster({ dispatch, timers: REAL_TIMERS });

/** @param {unknown} err */
function fail(err) {
  toast(explain(err));
}

const drafts = createDrafts({
  prefs: sessionPrefs,
  getDrafts: () => store.getState().drafts,
  timers: REAL_TIMERS,
});
const theme = createThemeEffects({
  root: document.documentElement,
  doc: document,
  getState: store.getState,
  dispatch,
  timers: REAL_TIMERS,
  random: Math.random,
});
const settings = createSettings({
  prefs,
  getState: store.getState,
  dispatch,
  showTheme: theme.show,
});

/** @param {string} hash */
function navigate(hash) {
  if (location.hash === hash) {
    syncRoute();
    return;
  }
  location.hash = hash;
}

const pastLoader = createPastLoader({
  history: (offset, limit, cwd, archived) => api.history(offset, limit, cwd, archived),
  getState: store.getState,
  dispatch,
  onError: fail,
});
const historyLoader = createHistoryLoader({
  historyOf: (sessionId) => api.historyOf(sessionId),
  getState: store.getState,
  dispatch,
});

const streams = createStreamController({
  getState: store.getState,
  dispatch,
  open: (options) =>
    openStream({
      ...options,
      fetch: doFetch,
      getToken: auth.token,
      timers: REAL_TIMERS,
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
  dispatch({ type: 'session/adopted', session: created });
  rememberDirectory(created.cwd);
  navigate(`#/s/${created.id}`);
}

/** @param {string} cwd */
function rememberDirectory(cwd) {
  dispatch({ type: 'cwd/changed', value: cwd });
  prefs.write(STORAGE_KEYS.lastCwd, cwd);
}

/** @param {import('../../protocol.js').PermissionMode} mode */
function rememberMode(mode) {
  dispatch({ type: 'mode/changed', value: mode });
  prefs.write(STORAGE_KEYS.mode, mode);
}

/** @param {string} harness */
function rememberHarness(harness) {
  dispatch({ type: 'harness/changed', value: harness });
  prefs.write(STORAGE_KEYS.harness, harness);
}

/** @param {string[]} sessionIds sessions that no longer exist */
function forgetSessions(sessionIds) {
  for (const sessionId of sessionIds) {
    dispatch({ type: 'history/invalidated', sessionId });
  }
  dispatch({ type: 'draft/dropped', keys: sessionIds });
  app.forgetDrafts(sessionIds);
  drafts.save();
  const open = openSessionId(store.getState());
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

/** @returns {string} */
function recentlyActiveText() {
  const { info } = store.getState();
  return info === null ? recentlyActiveMessage(null) : recentlyActiveMessage(info.limits.recentMs);
}

const modeActions = createModeActions({
  applyToSession: (sessionId, mode) => api.setMode(sessionId, mode),
  remember: rememberMode,
  fail,
});

const sessionActions = createSessionActions({
  api,
  getState: store.getState,
  adopt: adoptSession,
  navigate,
  rememberHarness,
  fail,
});

const unstarted = createUnstarted({
  getState: store.getState,
  dispatch,
  closeUnstarted: (sessionId) => api.closeUnstarted(sessionId),
  saveDrafts: drafts.save,
  navigate,
  send: sessionActions.send,
});

const feed = createFeed({
  getState: store.getState,
  dispatch,
  schedule(flush) {
    requestAnimationFrame(flush);
    setTimeout(flush, FRAME_FLUSH_FALLBACK_MS);
  },
  followedSession: streams.session,
  markGone: streams.markGone,
  openSessionId: () => openSessionId(store.getState()),
  isHidden: () => document.hidden,
  announce: (text) => app.announce(text),
  notify: (item) => showNotification(item, () => navigate(`#/s/${item.sessionId}`)),
  afterSessions() {
    if (unstarted.leaveGone()) {
      return;
    }
    streams.sync();
    historyLoader.ensureRouteData();
  },
  loadPast: () => pastLoader.load(false),
  afterGone: historyLoader.ensureRouteData,
});

const pastActions = createPastActions({
  api,
  getState: store.getState,
  toast,
  fail,
  reloadPast: () => pastLoader.load(false),
  refreshInfo,
  recentlyActiveText,
  forgetSessions,
  closeDialog: () => dispatch({ type: 'ui/dialog', value: null }),
  endRename: () => dispatch({ type: 'ui/rename', sessionId: null }),
});

const apiActions = createApiActions({
  api,
  getState: store.getState,
  dispatch,
  navigate,
  resume: (sessionId) => actions.resume(sessionId),
  fail,
});

/** @type {import('./ui/app.js').Actions} */
const actions = {
  ...modeActions,
  ...pastActions,
  ...apiActions,
  ...createMcpActions({ api, dispatch }),
  async newSession() {
    await attempt(() => sessionActions.start(newSessionCwd(store.getState())), fail, null);
  },
  setHarness: (sessionId, harness) => sessionActions.switchHarness(sessionId, harness),
  async startIn(path) {
    try {
      await sessionActions.start(path);
    } catch (err) {
      return explain(err);
    }
    dispatch({ type: 'ui/open', name: 'picker', open: false });
    return null;
  },
  setFilter(cwd) {
    dispatch({ type: 'filter/changed', value: cwd });
    pastLoader.load(false);
  },
  notify: toast,
  setShowArchived(show) {
    dispatch({ type: 'archived/changed', value: show });
    pastLoader.load(false);
  },
  askDelete: (item) =>
    dispatch({
      type: 'ui/dialog',
      value: { kind: 'delete', id: item.id, title: item.title, cwd: item.cwd },
    }),
  openCleanup: (cwd) => dispatch({ type: 'ui/dialog', value: { kind: 'cleanup', cwd } }),
  openImage: (sessionId, uuid, index, label) =>
    dispatch({ type: 'ui/dialog', value: { kind: 'image', sessionId, uuid, index, label } }),
  closeDialog: () => dispatch({ type: 'ui/dialog', value: null }),
  openSession: (sessionId) => navigate(`#/s/${sessionId}`),
  loadMore: () => pastLoader.load(true),
  retryStream: streams.restart,
  retryHistory: historyLoader.retry,
  async send(text, attachments, options) {
    const sent = await unstarted.send(text, attachments, options);
    // A command is not a prompt, so it never calls the theme
    if (sent && !options?.shell) {
      theme.answerWake(text);
    }
    return sent;
  },
  async resume(sessionId) {
    const session = await sessionActions.resume(sessionId);
    if (session !== null) {
      dispatch({ type: 'session/dropped', sessionId });
      streams.restart();
    }
  },
  async confirm(message) {
    return window.confirm(message);
  },
  setTheme(name) {
    settings.saveTheme(name);
    theme.show(name);
  },
  toggleFold(cwd) {
    const { folded } = store.getState();
    dispatch({
      type: 'folded/changed',
      value: folded.includes(cwd) ? folded.filter((other) => other !== cwd) : [...folded, cwd],
    });
  },
  resizeSidebar: (width) => dispatch({ type: 'sidebar/resized', value: width }),
  saveSidebarWidth: settings.saveSidebarWidth,
  async toggleNotify() {
    dispatch({
      type: 'notify/changed',
      value: await toggleNotify(store.getState().notify, prefs),
    });
  },
  setDrawer: (open) => dispatch({ type: 'ui/open', name: 'drawer', open }),
  setHelp: (open) => dispatch({ type: 'ui/open', name: 'help', open }),
  setPopover: (popover) => dispatch({ type: 'ui/popover', value: popover }),
  startRename(sessionId) {
    dispatch({ type: 'ui/rename', sessionId });
    navigate(`#/s/${sessionId}`);
  },
  endRename: () => dispatch({ type: 'ui/rename', sessionId: null }),
  async compact(sessionId) {
    actions.setPopover(null);
    await apiActions.compact(sessionId);
  },
  setActivity(open) {
    dispatch({ type: 'ui/open', name: 'activity', open });
    streams.sync();
  },
  setSwitcher: (open) => dispatch({ type: 'ui/open', name: 'switcher', open }),
  setPicker(open) {
    dispatch({ type: 'ui/open', name: 'picker', open });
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
};

const app = createApp({
  store,
  actions,
  root: /** @type {HTMLElement} */ (document.getElementById('app')),
});
setCopySuccessHandler(() => app.announce('Copied'));

/** @param {import('../../protocol.js').ServerInfo} info */
function start(info) {
  dispatch({
    type: 'info/loaded',
    info,
    preferredMode: prefs.read(STORAGE_KEYS.mode),
    preferredHarness: prefs.read(STORAGE_KEYS.harness),
  });
  dispatch({ type: 'cwd/changed', value: prefs.read(STORAGE_KEYS.lastCwd) });
  prefs.write(STORAGE_KEYS.name, info.name);
  dispatch({ type: 'draft/restored', drafts: drafts.load() });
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
  unstarted.carryNewDraft(route);
  dispatch({ type: 'route/changed', value: route });
  streams.sync();
  historyLoader.ensureRouteData();
}

const pageSync = createPageSync({
  getState: store.getState,
  dispatch,
  isHidden: () => document.hidden,
  settings,
  auth,
  signOut,
  restartStream: streams.restart,
  connect: connector.connect,
  saveDrafts: drafts.save,
  syncThemeColor: theme.syncColor,
  updateChrome,
  closeStaleNotifications,
});

function boot() {
  const link = /^#login=([^&]+)/.exec(location.hash);
  if (link) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  dispatch({ type: 'name/restored', value: prefs.read(STORAGE_KEYS.name) });
  settings.restore();
  app.start();
  installKeyboard({ getContext: app.keyContext, onCommand: app.handle });
  window.addEventListener('hashchange', syncRoute);
  window.addEventListener('storage', pageSync.followOtherTabs);
  window.addEventListener('pagehide', drafts.save);
  document.addEventListener('visibilitychange', pageSync.onVisibilityChange);
  window.addEventListener('focus', pageSync.retryRefusedStream);
  store.subscribe(pageSync.onStoreChange);
  connector.connect(link ? link[1] : null);
}

boot();
