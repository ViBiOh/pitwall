import { DRAFT_SAVE_MS } from '../constants.js';
import { STORAGE_KEYS } from './storage-keys.js';
import { createTimer } from './timer.js';

/** @typedef {ReturnType<typeof import('./preferences.js').createPreferences>} Preferences */

/**
 * Keeps the unsent messages across a reload of the tab.
 * @template Handle
 * @param {object} deps
 * @param {Preferences} deps.prefs per tab storage
 * @param {() => Record<string, string>} deps.getDrafts
 * @param {import('./timer.js').Timers<Handle>} deps.timers
 */
export function createDrafts({ prefs, getDrafts, timers }) {
  const timer = createTimer(timers);

  function save() {
    timer.cancel();
    const drafts = Object.fromEntries(
      Object.entries(getDrafts()).filter(([, text]) => text !== ''),
    );
    prefs.write(STORAGE_KEYS.drafts, JSON.stringify(drafts));
  }

  return {
    save,
    /** Typing saves once it pauses. */
    changed() {
      timer.start(save, DRAFT_SAVE_MS);
    },
    /** @returns {Record<string, string>} */
    load() {
      try {
        const parsed = JSON.parse(prefs.read(STORAGE_KEYS.drafts) ?? '{}');
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return {};
        }
        return Object.fromEntries(
          Object.entries(parsed).filter(([, text]) => typeof text === 'string'),
        );
      } catch {
        return {};
      }
    },
  };
}
