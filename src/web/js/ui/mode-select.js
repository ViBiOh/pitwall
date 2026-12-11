import { MODE_HINTS, MODE_LABELS } from '../lib/format.js';
import { createPendingPick } from '../lib/pending-pick.js';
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
  const pick = createPendingPick();

  select.addEventListener('change', async () => {
    const choice = select.value;
    const ticket = pick.begin(choice);
    const outcome = await onChange(/** @type {PermissionMode} */ (choice));
    const restored = pick.settle(ticket, outcome?.mode ?? null);
    if (restored !== null) {
      select.value = restored;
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
      select.value = pick.show(reported);
      const shown = select.value;
      select.title =
        shown === '' ? '' : `${MODE_LABELS[shown] ?? shown}: ${MODE_HINTS[shown] ?? ''}`;
    },
  };
}
