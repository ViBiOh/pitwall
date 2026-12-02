import { MODE_HINTS, MODE_LABELS } from '../lib/format.js';
import { make } from './dom.js';

/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */

/**
 * @param {object} deps
 * @param {(mode: PermissionMode) => Promise<{mode: PermissionMode}|null>} deps.onChange resolves the mode now in effect, null when the change failed
 */
export function createModeSelect({ onChange }) {
  const select = /** @type {HTMLSelectElement} */ (
    make('select', { class: 'mode-select', 'aria-label': 'Permission mode' })
  );
  let optionsKey = '';
  /** @type {string} */
  let confirmed = '';
  /** @type {string|null} */
  let picked = null;

  select.addEventListener('change', async () => {
    const choice = select.value;
    picked = choice;
    const outcome = await onChange(/** @type {PermissionMode} */ (choice));
    if (outcome === null) {
      picked = null;
      select.value = confirmed;
    } else {
      picked = outcome.mode;
    }
  });

  return {
    el: select,
    /**
     * @param {PermissionMode[]} modes
     * @param {PermissionMode|null} value the mode the server reports, null before the server info arrives
     */
    update(modes, value) {
      const key = modes.join();
      if (optionsKey !== key) {
        optionsKey = key;
        select.replaceChildren(
          ...modes.map((mode) =>
            make('option', { value: mode, title: MODE_HINTS[mode] }, MODE_LABELS[mode] ?? mode),
          ),
        );
      }
      const reported = value ?? '';
      // The pick stays on screen until the server's own report catches up with it or moves elsewhere.
      if (picked !== null && (reported === picked || reported !== confirmed)) {
        picked = null;
      }
      confirmed = reported;
      select.value = picked ?? reported;
      const shown = select.value;
      select.title =
        shown === '' ? '' : `${MODE_LABELS[shown] ?? shown}: ${MODE_HINTS[shown] ?? ''}`;
    },
  };
}
