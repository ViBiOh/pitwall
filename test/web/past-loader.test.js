import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { PAST_REFRESH_MAX_PAGES } from '../../src/web/js/constants.js';
import { createPastLoader } from '../../src/web/js/lib/past-loader.js';
import { createStore, reducer } from '../../src/web/js/lib/store.js';
import { initialState } from '../../src/web/js/lib/state.js';
import { serverInfo } from './helpers/server-info.js';
import { pastSession } from './helpers/wire-events.js';
import { settle } from '../helpers/wait.js';

/** @typedef {import('../../src/protocol.js').HistoryPage} HistoryPage */

/**
 * @typedef {object} Call
 * @property {number} offset
 * @property {number} limit
 * @property {string|null} cwd
 * @property {string} archived
 * @property {(page: HistoryPage) => void} resolve
 * @property {(err: Error) => void} reject
 */

/** @type {Call[]} */
let calls;
/** @type {unknown[]} */
let errors;
/** @type {ReturnType<typeof createStore<import('../../src/web/js/lib/state.js').AppState, import('../../src/web/js/lib/state.js').Action>>} */
let store;
/** @type {ReturnType<typeof createPastLoader>} */
let loader;

/**
 * @param {string[]} ids
 * @param {number} [nextOffset]
 * @param {boolean} [hasMore]
 * @returns {HistoryPage}
 */
const page = (ids, nextOffset = ids.length, hasMore = false) => ({
  sessions: ids.map((sessionId) => pastSession({ id: sessionId })),
  hasMore,
  nextOffset,
});

/** @param {number} count */
const ids = (count) => Array.from({ length: count }, (_unused, index) => `s${index}`);
const listed = () => store.getState().past.items.map((item) => item.id);
beforeEach(() => {
  calls = [];
  errors = [];
  store = createStore(reducer, { ...initialState, info: serverInfo() });
  loader = createPastLoader({
    history: (offset, limit, cwd, archived) =>
      new Promise((resolve, reject) => {
        calls.push({ offset, limit, cwd, archived, resolve, reject });
      }),
    getState: store.getState,
    dispatch: store.dispatch,
    onError: (err) => errors.push(err),
  });
});

describe('past list loader', () => {
  it('loads the first page and marks the list busy meanwhile', async () => {
    const done = loader.load(false);
    assert.equal(store.getState().past.loading, true);
    calls[0].resolve(page(ids(50), 50, true));
    await done;
    assert.equal(listed().length, 50);
    assert.deepEqual(
      [
        store.getState().past.loading,
        store.getState().past.hasMore,
        store.getState().past.nextOffset,
      ],
      [false, true, 50],
    );
    assert.deepEqual([calls[0].offset, calls[0].limit, calls[0].archived], [0, 50, 'exclude']);
  });

  it('asks for archived sessions and one project when the sidebar does', async () => {
    store.dispatch({ type: 'archived/changed', value: true });
    store.dispatch({ type: 'filter/changed', value: '/work/a' });
    const done = loader.load(false);
    calls[0].resolve(page([]));
    await done;
    assert.deepEqual([calls[0].cwd, calls[0].archived], ['/work/a', 'include']);
  });

  it('appends the next page from where the list ended', async () => {
    const first = loader.load(false);
    calls[0].resolve(page(['a', 'b'], 2));
    await first;
    const more = loader.load(true);
    assert.equal(calls[1].offset, 2);
    calls[1].resolve(page(['c'], 3));
    await more;
    assert.deepEqual(listed(), ['a', 'b', 'c']);
  });

  /** @type {Record<string, (call: Call) => void>} */
  const olderOutcomes = {
    'drops an older answer that arrives after a newer one': (call) => call.resolve(page(['old'])),
    'keeps a newer success when an older request fails afterwards': (call) =>
      call.reject(new Error('boom')),
  };
  for (const [name, settleOlder] of Object.entries(olderOutcomes)) {
    it(name, async () => {
      const older = loader.load(false);
      const newer = loader.load(false);
      calls[1].resolve(page(['new']));
      await newer;
      settleOlder(calls[0]);
      await older;
      assert.deepEqual(listed(), ['new']);
      assert.deepEqual(errors, []);
      assert.equal(store.getState().past.loading, false);
    });
  }

  it('reports the failure of the newest request and keeps the list', async () => {
    const first = loader.load(false);
    calls[0].resolve(page(['a']));
    await first;
    const failing = loader.load(false);
    const boom = new Error('boom');
    calls[1].reject(boom);
    await failing;
    assert.deepEqual(listed(), ['a']);
    assert.deepEqual(errors, [boom]);
    assert.equal(store.getState().past.loading, false);
  });

  it('drops a page of "Load more" that a refresh has overtaken', async () => {
    const first = loader.load(false);
    calls[0].resolve(page(['a', 'b'], 2));
    await first;
    const more = loader.load(true);
    const refresh = loader.load(false);
    calls[2].resolve(page(['a', 'b', 'x'], 3));
    await refresh;
    calls[1].resolve(page(['c'], 3));
    await more;
    assert.deepEqual(listed(), ['a', 'b', 'x']);
  });

  it('refreshes as many sessions as the list holds, in as few requests as the server allows', async () => {
    const first = loader.load(false);
    calls[0].resolve(page(ids(50), 50, true));
    await first;
    const more = loader.load(true);
    calls[1].resolve(page(ids(150).slice(50, 100), 100, true));
    await more;
    const third = loader.load(true);
    calls[2].resolve(page(ids(150).slice(100), 150, true));
    await third;
    assert.equal(listed().length, 150);

    const refresh = loader.load(false);
    assert.deepEqual([calls[3].offset, calls[3].limit], [0, 100]);
    calls[3].resolve(page(ids(100), 100, true));
    await settle();
    assert.deepEqual([calls[4].offset, calls[4].limit], [100, 50]);
    calls[4].resolve(page(ids(150).slice(100), 150, true));
    await refresh;
    assert.equal(listed().length, 150);
    assert.deepEqual(
      [store.getState().past.hasMore, store.getState().past.nextOffset],
      [true, 150],
    );
  });

  it('keeps the part of a long list that the page cap leaves out', async () => {
    const held = ids(700);
    store.dispatch({
      type: 'past/loaded',
      cwd: null,
      archived: false,
      append: false,
      items: held.map((sessionId) => pastSession({ id: sessionId })),
      hasMore: true,
      nextOffset: 700,
    });
    const refresh = loader.load(false);
    for (let index = 0; index < PAST_REFRESH_MAX_PAGES; index++) {
      assert.deepEqual([calls[index].offset, calls[index].limit], [index * 100, 100]);
      calls[index].resolve(
        page(held.slice(index * 100, index * 100 + 100), index * 100 + 100, true),
      );
      await settle();
    }
    await refresh;
    assert.deepEqual(listed(), held);
    assert.deepEqual(
      [store.getState().past.hasMore, store.getState().past.nextOffset],
      [true, 700],
    );
    assert.equal(calls.length, PAST_REFRESH_MAX_PAGES);
  });

  it('refreshes a short list with one page', async () => {
    const first = loader.load(false);
    calls[0].resolve(page(['a'], 1));
    await first;
    const refresh = loader.load(false);
    assert.equal(calls[1].limit, 50);
    calls[1].resolve(page(['a', 'b'], 2));
    await refresh;
    assert.equal(calls.length, 2);
    assert.deepEqual(listed(), ['a', 'b']);
  });

  it('stops asking when a scan returns empty pages for ever', async () => {
    const first = loader.load(false);
    calls[0].resolve(page(ids(50), 50, true));
    await first;
    const refresh = loader.load(false);
    for (let index = 1; index <= 6; index++) {
      await settle();
      calls[index].resolve(page([], index * 10, true));
    }
    await refresh;
    assert.equal(calls.length, 7);
  });

  it('drops a refresh that was started under another filter', async () => {
    const stale = loader.load(false);
    store.dispatch({ type: 'filter/changed', value: '/work/a' });
    calls[0].resolve(page(['old']));
    await stale;
    assert.deepEqual(listed(), []);
  });
});
