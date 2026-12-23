import { PAST_PAGE_SIZE, PAST_REFRESH_MAX_PAGES } from '../constants.js';
import { createTicket } from './ticket.js';

/** @typedef {import('./state.js').AppState} AppState */
/** @typedef {import('./state.js').Action} Action */
/** @typedef {import('../../../protocol.js').HistoryPage} HistoryPage */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */
/** @typedef {import('../../../protocol.js').ArchivedFilter} ArchivedFilter */

/**
 * Only the newest request may change the list: an older answer, a failure included, is dropped.
 * @param {object} deps
 * @param {(offset: number, limit: number, cwd: string|null, archived: ArchivedFilter) => Promise<HistoryPage>} deps.history
 * @param {() => AppState} deps.getState
 * @param {(action: Action) => void} deps.dispatch
 * @param {(err: unknown) => void} deps.onError
 */
export function createPastLoader({ history, getState, dispatch, onError }) {
  const newest = createTicket();

  /**
   * A refresh asks for as many sessions as the list holds, so "Load more" is not undone by it.
   * @param {number} ticket
   * @param {string|null} cwd
   * @param {ArchivedFilter} archived
   * @param {AppState['past']} held the list on screen, whose part past the page cap is kept as it is
   * @returns {Promise<{items: PastSession[], hasMore: boolean, nextOffset: number}|null>} null once superseded, or while the server limits are not loaded
   */
  async function refresh(ticket, cwd, archived, held) {
    const info = getState().info;
    if (info === null) {
      return null;
    }
    const target = Math.max(held.items.length, PAST_PAGE_SIZE);
    /** @type {PastSession[]} */
    const items = [];
    const seen = new Set();
    let offset = 0;
    let hasMore = true;
    const maxLimit = info.limits.historyMaxLimit;
    for (
      let pages = 0;
      pages < PAST_REFRESH_MAX_PAGES && hasMore && items.length < target;
      pages++
    ) {
      const limit = Math.min(maxLimit, target - items.length);
      const page = await history(offset, limit, cwd, archived);
      if (newest.isStale(ticket)) {
        return null;
      }
      for (const item of page.sessions) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
        }
      }
      offset = page.nextOffset;
      hasMore = page.hasMore;
    }
    if (hasMore && items.length < target && held.items.length > items.length) {
      const kept = held.items.slice(items.length).filter((item) => !seen.has(item.id));
      return { items: [...items, ...kept], hasMore: held.hasMore, nextOffset: held.nextOffset };
    }
    return { items, hasMore, nextOffset: offset };
  }

  return {
    /** drops every answer still on its way */
    cancel() {
      newest.cancel();
    },
    /** @param {boolean} append the next page of the list, instead of a fresh look at what it holds */
    async load(append) {
      const ticket = newest.begin();
      const { past, projectFilter: cwd, showArchived } = getState();
      const archived = showArchived ? 'include' : 'exclude';
      dispatch({ type: 'past/loading' });
      try {
        const result = append
          ? await history(past.nextOffset, PAST_PAGE_SIZE, cwd, archived).then((page) => ({
              items: page.sessions,
              hasMore: page.hasMore,
              nextOffset: page.nextOffset,
            }))
          : await refresh(ticket, cwd, archived, past);
        if (result === null || newest.isStale(ticket)) {
          return;
        }
        dispatch({ type: 'past/loaded', cwd, archived: showArchived, append, ...result });
      } catch (err) {
        if (!newest.isStale(ticket)) {
          dispatch({ type: 'past/failed' });
          onError(err);
        }
      }
    },
  };
}
