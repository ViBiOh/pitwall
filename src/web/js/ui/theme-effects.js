import { WAKE_EFFECT_MS } from '../constants.js';
import { createTimer } from '../lib/timer.js';
import { DEFAULT_THEME, currentTheme, isWakeCall, pickReply } from '../lib/theme.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../lib/store.js').Action} Action */

/**
 * What a theme does to the page itself: its id on the root element, the colour of the browser
 * chrome and the effect of its wake word.
 * @template Handle
 * @param {object} deps
 * @param {HTMLElement} deps.root the document element
 * @param {Pick<Document, 'querySelectorAll'>} deps.doc
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 * @param {import('../lib/timer.js').Timers<Handle>} deps.timers
 * @param {() => number} deps.random in [0, 1)
 */
export function createThemeEffects({ root, doc, getState, dispatch, timers, random }) {
  const wakeTimer = createTimer(timers);
  /** @type {string|null|undefined} */
  let shownColor;

  root.style.setProperty('--wake-ms', `${WAKE_EFFECT_MS}ms`);

  function endWake() {
    wakeTimer.cancel();
    delete root.dataset.summoned;
    dispatch({ type: 'ui/wake', reply: null });
  }

  return {
    /** @param {string|null} theme null for the built in look */
    show(theme) {
      endWake();
      const shown = theme ?? DEFAULT_THEME.id;
      root.dataset.theme = shown;
      dispatch({ type: 'theme/changed', theme: shown });
    },
    // The theme colors arrive with the server info, after the theme itself is shown
    syncColor() {
      const color = currentTheme(getState()).themeColor;
      if (color === shownColor) {
        return;
      }
      shownColor = color;
      for (const meta of doc.querySelectorAll('meta[name="theme-color"]')) {
        if (meta instanceof HTMLMetaElement) {
          meta.dataset.base ??= meta.content;
          meta.content = color ?? meta.dataset.base ?? meta.content;
        }
      }
    },
    /** @param {string} text a prompt that went out */
    answerWake(text) {
      const theme = currentTheme(getState());
      if (!isWakeCall(theme, text)) {
        return;
      }
      // Removing the attribute first restarts the animation of a call made while one still plays
      delete root.dataset.summoned;
      void root.offsetWidth;
      root.dataset.summoned = '';
      wakeTimer.start(endWake, WAKE_EFFECT_MS);
      dispatch({ type: 'ui/wake', reply: pickReply(theme, random()) ?? '' });
    },
  };
}
