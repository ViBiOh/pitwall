import { stillNeedsNotice } from './attention.js';
import { SIGNED_OUT } from './auth.js';
import { chromeOf } from './chrome.js';
import { openSessionId, openSummary } from './selectors.js';
import { STORAGE_KEYS } from './storage-keys.js';
import { currentTheme } from './theme.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('./state.js').Action} Action */

/**
 * @param {AppState} state
 * @returns {Parameters<typeof chromeOf>[0]}
 */
function chromeInput(state) {
  const { route } = state;
  let sessionTitle = null;
  if (route.view === 'session') {
    sessionTitle =
      openSummary(state)?.title ??
      state.past.items.find((item) => item.id === route.id)?.title ??
      null;
  }
  return {
    attention: state.attention.length,
    busy: state.sessions.filter(
      (session) => session.status === 'running' || session.status === 'background',
    ).length,
    name: currentTheme(state).productName ?? state.info?.name ?? 'pitwall',
    sessionTitle,
  };
}

/**
 * Keeps the page in step with the store, the other tabs and the visibility of the tab.
 * @param {object} deps
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 * @param {() => boolean} deps.isHidden the tab is in the background
 * @param {Pick<ReturnType<typeof import('./settings.js').createSettings>, 'follow'|'saveFolded'>} deps.settings
 * @param {Pick<ReturnType<typeof import('./auth.js').createAuth>, 'sync'>} deps.auth
 * @param {(message: string|null) => void} deps.signOut
 * @param {() => void} deps.restartStream
 * @param {(input: string|null) => void} deps.connect
 * @param {() => void} deps.saveDrafts
 * @param {() => void} deps.syncThemeColor
 * @param {(chrome: ReturnType<typeof chromeOf>) => void} deps.updateChrome
 * @param {(stillNeeded: (sessionId: string, kind: string|undefined) => boolean) => void} deps.closeStaleNotifications
 */
export function createPageSync({
  getState,
  dispatch,
  isHidden,
  settings,
  auth,
  signOut,
  restartStream,
  connect,
  saveDrafts,
  syncThemeColor,
  updateChrome,
  closeStaleNotifications,
}) {
  function clearSeenAttention() {
    const sessionId = openSessionId(getState());
    if (sessionId !== null && !isHidden() && getState().attention.includes(sessionId)) {
      dispatch({ type: 'attention/cleared', sessionId });
    }
  }

  function retryRefusedStream() {
    if (getState().connection === 'refused' && !isHidden()) {
      restartStream();
    }
  }

  return {
    clearSeenAttention,
    retryRefusedStream,
    /** @param {{key: string|null, newValue: string|null}} event a change another tab made to the storage */
    followOtherTabs(event) {
      if (settings.follow(event)) {
        return;
      }
      if (event.key !== null && event.key !== STORAGE_KEYS.token) {
        return;
      }
      const change = auth.sync();
      const ready = getState().boot === 'ready';
      if (change === 'removed' && ready) {
        signOut(SIGNED_OUT);
      } else if (change === 'changed' && ready) {
        restartStream();
      } else if (change === 'changed') {
        connect(null);
      }
    },
    onVisibilityChange() {
      if (isHidden()) {
        saveDrafts();
      }
      clearSeenAttention();
      retryRefusedStream();
    },
    onStoreChange() {
      clearSeenAttention();
      const state = getState();
      closeStaleNotifications((sessionId, kind) => stillNeedsNotice(state, sessionId, kind));
      settings.saveFolded();
      updateChrome(chromeOf(chromeInput(getState())));
      syncThemeColor();
    },
  };
}
