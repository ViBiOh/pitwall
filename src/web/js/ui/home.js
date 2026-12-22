import { HOME_RECENT } from '../constants.js';
import { relativeTime, revealInvisible } from '../lib/format.js';
import { currentTheme, productName } from '../lib/theme.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { KEYS, withShortcut } from './platform.js';

/** @typedef {import('../lib/state.js').AppState} AppState */

/**
 * @param {object} deps
 * @param {{newSession: () => void, openSession: (sessionId: string) => void}} deps.actions
 */
export function createHome({ actions }) {
  const root = make('div', { class: 'home' });
  let homeKey = '';

  return {
    el: root,
    reset() {
      homeKey = '';
    },
    /** @param {AppState} state */
    update(state) {
      const recent = state.past.items.slice(0, HOME_RECENT);
      const now = Date.now();
      const theme = currentTheme(state);
      const key = [
        theme.id,
        state.info?.defaultCwd ?? '',
        ...recent.map((past) => `${past.id}|${past.title}|${relativeTime(past.lastModified, now)}`),
      ].join('\n');
      if (key === homeKey) {
        return;
      }
      homeKey = key;
      setChildren(
        root,
        make('h1', { class: 'wordmark' }, productName(theme)),
        theme.greeting === null ? null : make('p', { class: 'theme-greeting' }, theme.greeting),
        make('p', { class: 'cwd muted' }, state.info?.defaultCwd ?? ''),
        make(
          'button',
          {
            type: 'button',
            class: 'primary',
            ...withShortcut('New session', KEYS.pickProject),
            on: { click: () => actions.newSession() },
          },
          icon('plus'),
          'New session',
        ),
        recent.length > 0
          ? make(
              'div',
              { class: 'home-recent' },
              make('h2', null, 'Recent'),
              make(
                'ul',
                null,
                recent.map((past) =>
                  make(
                    'li',
                    null,
                    make(
                      'button',
                      {
                        type: 'button',
                        class: 'row-button',
                        on: { click: () => actions.openSession(past.id) },
                      },
                      make('span', { class: 'row-title' }, revealInvisible(past.title)),
                      make('span', { class: 'row-meta' }, relativeTime(past.lastModified, now)),
                    ),
                  ),
                ),
              ),
            )
          : null,
      );
    },
  };
}
