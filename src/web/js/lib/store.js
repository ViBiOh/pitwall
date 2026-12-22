import { reduceApp } from './reducers/app.js';
import { reducePast } from './reducers/past.js';
import { reducePrefs } from './reducers/prefs.js';
import { reduceSession } from './reducers/session.js';
import { reduceUi } from './reducers/ui.js';

const SLICES = [reduceApp, reduceSession, reducePast, reducePrefs, reduceUi];

/**
 * Every action belongs to one slice, the others hand the state back.
 * @param {import('./state.js').AppState} state
 * @param {import('./state.js').Action} action
 * @returns {import('./state.js').AppState}
 */
export function reducer(state, action) {
  return SLICES.reduce((current, reduce) => reduce(current, action), state);
}

/**
 * @template S, A
 * @param {(state: S, action: A) => S} reduce
 * @param {S} initial
 * @returns {{getState: () => S, dispatch: (action: A) => void, subscribe: (listener: (state: S, action: A) => void) => () => void}}
 */
export function createStore(reduce, initial) {
  let state = initial;
  /** @type {Set<(state: S, action: A) => void>} */
  const listeners = new Set();
  return {
    getState: () => state,
    dispatch(action) {
      const next = reduce(state, action);
      if (next === state) {
        return;
      }
      state = next;
      for (const listener of [...listeners]) {
        listener(state, action);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
