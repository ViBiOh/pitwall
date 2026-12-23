import { STORAGE_KEYS } from './storage-keys.js';
import { parseFolded } from './projects.js';
import { parseSidebarWidth } from './sidebar-width.js';

/**
 * The settings kept in the storage of the browser and shared with the other tabs. Restoring at boot
 * and following another tab run the same step. Mode, last directory, name, notifications, drafts and
 * token are not here: they are read at other moments (after the server info, on demand) or are not
 * shared.
 * @param {object} deps
 * @param {{read: (key: string) => string|null, write: (key: string, value: string) => void}} deps.prefs
 * @param {() => import('./state.js').AppState} deps.getState
 * @param {(action: import('./state.js').Action) => void} deps.dispatch
 * @param {(theme: string|null) => void} deps.showTheme
 */
export function createSettings({ prefs, getState, dispatch, showTheme }) {
  // The reducer also unfolds a project on its own, so the folded list is saved on every change of
  // the store; the last text written or read keeps a value that came from another tab from being
  // written back
  let savedFolded = '[]';

  /** @param {string|null} raw */
  function applyFolded(raw) {
    const folded = parseFolded(raw);
    savedFolded = JSON.stringify(folded);
    dispatch({ type: 'folded/changed', value: folded });
  }

  /** @param {string|null} raw */
  function applySidebarWidth(raw) {
    dispatch({ type: 'sidebarWidth/changed', value: parseSidebarWidth(raw) });
  }

  /** @type {Map<string, (raw: string|null) => void>} */
  const appliers = new Map([
    [STORAGE_KEYS.theme, showTheme],
    [STORAGE_KEYS.folded, applyFolded],
    [STORAGE_KEYS.sidebarWidth, applySidebarWidth],
  ]);

  return {
    restore() {
      for (const [key, apply] of appliers) {
        apply(prefs.read(key));
      }
    },
    /**
     * @param {{key: string|null, newValue: string|null}} event
     * @returns {boolean} whether the key is a setting of this table
     */
    follow(event) {
      const apply = event.key === null ? undefined : appliers.get(event.key);
      if (apply === undefined) {
        return false;
      }
      apply(event.newValue);
      return true;
    },
    saveFolded() {
      const text = JSON.stringify(getState().folded);
      if (text !== savedFolded) {
        savedFolded = text;
        prefs.write(STORAGE_KEYS.folded, text);
      }
    },
    // Explicit writes: the theme state is set by showing it, and the sidebar width changes on every
    // pointer move of a drag but is saved once at its end
    /** @param {string} name */
    saveTheme(name) {
      prefs.write(STORAGE_KEYS.theme, name);
    },
    saveSidebarWidth() {
      prefs.write(STORAGE_KEYS.sidebarWidth, String(getState().sidebarWidth));
    },
  };
}
