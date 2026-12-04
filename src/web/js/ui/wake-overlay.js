import { make, setChildren } from './dom.js';

/** @typedef {import('../lib/store.js').AppState['ui']['wake']} Wake */

export function createWakeOverlay() {
  const root = make('div', { class: 'wake-overlay', role: 'status', hidden: true });
  let shownCount = 0;

  return {
    el: root,
    /** @param {Wake} wake */
    update(wake) {
      root.hidden = wake === null;
      // A new card for each call restarts the animation of the card still playing
      if (wake !== null && wake.count !== shownCount) {
        shownCount = wake.count;
        setChildren(
          root,
          make(
            'div',
            { class: 'wake-card' },
            make('div', { class: 'wake-reactor', 'aria-hidden': 'true' }),
            make('p', { class: 'wake-reply' }, wake.reply),
          ),
        );
      }
    },
  };
}
