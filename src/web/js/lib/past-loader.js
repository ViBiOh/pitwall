import { PAST_MAX_LIMIT, PAST_PAGE_SIZE, PAST_REFRESH_MAX_PAGES } from '../constants.js';

/** @typedef {import('./store.js').AppState} AppState */
/** @typedef {import('./store.js').Action} Action */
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
  let latest = 0;

  /**
   * A refresh asks for as many sessions as the list holds, so "Load more" is not undone by it.
   * @param {number} ticket
   * @param {string|null} cwd
   * @param {ArchivedFilter} archived
   * @param {AppState['past']} held the list on screen, whose part past the page cap is kept as it is
   * @returns {Promise<{items: PastSession[], hasMore: boolean, nextOffset: number}|null>} null once superseded
   */
  async function refresh(ticket, cwd, archived, held) {
    const target = Math.max(held.items.length, PAST_PAGE_SIZE);
    /** @type {PastSession[]} */
    const items = [];
    const seen = new Set();
    let offset = 0;
    let hasMore = true;
    for (
      let pages = 0;
      pages < PAST_REFRESH_MAX_PAGES && hasMore && items.length < target;
      pages++
    ) {
      const limit = Math.min(PAST_MAX_LIMIT, target - items.length);
      const page = await history(offset, limit, cwd, archived);
      if (ticket !== latest) {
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
      latest += 1;
    },
    /** @param {boolean} append the next page of the list, instead of a fresh look at what it holds */
    async load(append) {
      latest += 1;
      const ticket = latest;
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
        if (result === null || ticket !== latest) {
          return;
        }
        dispatch({ type: 'past/loaded', cwd, archived: showArchived, append, ...result });
      } catch (err) {
        if (ticket === latest) {
          dispatch({ type: 'past/failed' });
          onError(err);
        }
      }
    },
  };
}
