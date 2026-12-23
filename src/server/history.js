import {
  CLEANUP_BATCH_SIZE,
  CLEANUP_MAX_SCAN,
  HISTORY_MAX_MESSAGES,
  HISTORY_MAX_SCAN,
  EVENT_LOG_MAX_BYTES,
  EVENT_LOG_MAX_EVENTS,
  MAX_CONCURRENT_HISTORY_LOADS,
  MAX_IMAGE_BYTES,
  MAX_RECENT_PROJECTS,
  MILLIS_PER_DAY,
  PROJECT_SCAN_SESSIONS,
  RECENT_MS,
  RECENT_PROJECTS_CACHE_MS,
  TITLE_MAX_CHARS,
  UNTITLED_SESSION,
} from './constants.js';
import { DomainError } from './errors.js';
import { EventLog } from './event-log.js';
import { decodeCanonicalBase64, isImageMediaType, matchesSignature } from './images.js';
import { cleanText } from './text.js';

/** @typedef {typeof import('./project-root.js').createProjectRoot} CreateProjectRoot */
/** @typedef {import('./harness.js').HistorySource} HistorySource */
/** @typedef {import('./harness.js').SessionRow} SessionRow */
/** @typedef {import('../protocol.js').PastSession} PastSession */
/** @typedef {import('../protocol.js').ArchivedFilter} ArchivedFilter */
/** @typedef {{events: import('../protocol.js').SessionEvent[], trimmed: boolean}} HistoryEvents */
/** @typedef {{harness: string, id: string, cwd: string}} Transcript  a session of one harness, in its real directory */

/**
 * @param {SessionRow} row
 * @param {string} cwd
 * @param {number} now
 * @returns {PastSession}
 */
function toPast(row, cwd, now) {
  return {
    id: row.sessionId,
    harness: row.harness,
    cwd,
    title: cleanText(row.title, TITLE_MAX_CHARS) || UNTITLED_SESSION,
    lastModified: row.lastModified,
    createdAt: row.createdAt,
    gitBranch: row.gitBranch,
    recentlyActive: now - row.lastModified < RECENT_MS,
    archived: row.archived,
  };
}

/**
 * @param {ArchivedFilter} filter
 * @param {SessionRow} row
 */
const matchesArchived = (filter, row) =>
  filter === 'include' || (filter === 'only') === row.archived;

/**
 * Lists that are each newest first, merged newest first. Each list keeps its own order, and on a
 * tie the earlier list goes first.
 * @param {SessionRow[][]} lists
 * @returns {SessionRow[]}
 */
function mergeNewest(lists) {
  const heads = lists.map(() => 0);
  /** @type {SessionRow[]} */
  const merged = [];
  for (;;) {
    let pick = -1;
    for (const [index, list] of lists.entries()) {
      const head = list[heads[index]];
      if (head && (pick === -1 || head.lastModified > lists[pick][heads[pick]].lastModified)) {
        pick = index;
      }
    }
    if (pick === -1) {
      return merged;
    }
    merged.push(lists[pick][heads[pick]]);
    heads[pick] += 1;
  }
}

/**
 * Concurrent callers for one key get the promise of the read already running.
 * @template T
 * @param {Map<string, Promise<T>>} running
 * @param {string} key
 * @param {() => Promise<T>} start
 * @returns {Promise<T>}
 */
function shareInFlight(running, key, start) {
  const existing = running.get(key);
  if (existing) {
    return existing;
  }
  const started = start().finally(() => running.delete(key));
  running.set(key, started);
  return started;
}

/** @param {Transcript} transcript */
const keyOf = ({ harness, id, cwd }) => `${harness}\0${id}\0${cwd}`;

/**
 * The past sessions of every harness, as one list.
 * @param {{sources: HistorySource[], root: ReturnType<CreateProjectRoot>, now?: () => number}} deps
 */
export function createHistory({ sources, root, now = Date.now }) {
  const byHarness = new Map(sources.map((source) => [source.harness, source]));
  /** @type {{at: number, dirs: string[]} | null} */
  let projectsCache = null;
  let projectsGeneration = 0;
  /** @type {Map<string, Promise<HistoryEvents>>} */
  const loading = new Map();
  /** @type {Map<string, Promise<unknown[]>>} */
  const readingMessages = new Map();
  /** @type {(() => void)[]} */
  const loadQueue = [];
  let loadsRunning = 0;

  /** @param {string} harness */
  function sourceOf(harness) {
    const source = byHarness.get(harness);
    if (!source) {
      throw new DomainError('not_found', 'No such session');
    }
    return source;
  }

  /**
   * The newest `limit` sessions of every source, merged.
   * @param {{dir?: string}} options
   * @param {number} limit
   * @returns {Promise<{rows: SessionRow[], complete: boolean}>} complete when no source had more
   */
  async function newest(options, limit) {
    const lists = await Promise.all(sources.map((source) => source.list({ ...options, limit })));
    return {
      rows: mergeNewest(lists).slice(0, limit),
      complete: lists.every((list) => list.length < limit),
    };
  }

  /**
   * Rows come in batches so that rows filtered out never shorten a page. Every call lists again
   * from the newest and the batch doubles each time, because a source reads every row before the
   * offset anyway, and the sources can only be merged from their newest row.
   * @param {{dir?: string}} options
   * @param {number} offset
   * @param {number} firstBatch
   * @returns {AsyncGenerator<SessionRow>}
   */
  async function* rows(options, offset, firstBatch) {
    let seen = 0;
    for (let size = firstBatch; ; size *= 2) {
      const { rows: listed, complete } = await newest(options, offset + size);
      const batch = listed.slice(offset);
      yield* batch.slice(seen);
      if (complete) {
        return;
      }
      seen = batch.length;
    }
  }

  /** @returns {Promise<() => void>} */
  async function acquireLoad() {
    if (loadsRunning >= MAX_CONCURRENT_HISTORY_LOADS) {
      await new Promise((resolve) => loadQueue.push(() => resolve(undefined)));
    } else {
      loadsRunning += 1;
    }
    return () => {
      const next = loadQueue.shift();
      if (next) {
        next();
      } else {
        loadsRunning -= 1;
      }
    };
  }

  /**
   * @template T
   * @param {() => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function readLimited(work) {
    const release = await acquireLoad();
    try {
      return await work();
    } finally {
      release();
    }
  }

  /**
   * Concurrent image requests for one session share a single transcript read.
   * @param {Transcript} transcript
   */
  function readMessages(transcript) {
    return shareInFlight(readingMessages, keyOf(transcript), () =>
      readLimited(() => sourceOf(transcript.harness).read(transcript.id, transcript.cwd)),
    );
  }

  /**
   * @param {Transcript} transcript
   * @returns {Promise<HistoryEvents>}
   */
  async function readHistoryEvents(transcript) {
    const source = sourceOf(transcript.harness);
    const messages = await readLimited(() => source.read(transcript.id, transcript.cwd));
    const log = new EventLog({
      maxEvents: EVENT_LOG_MAX_EVENTS,
      maxBytes: EVENT_LOG_MAX_BYTES,
      now: () => 0,
    });
    for (const output of source.outputs(messages.slice(-HISTORY_MAX_MESSAGES))) {
      if (output.kind === 'event') {
        log.append(output.event);
      }
    }
    return {
      events: log.all(),
      trimmed: messages.length > HISTORY_MAX_MESSAGES || log.evictedThrough > 0,
    };
  }

  /** @param {string | undefined} cwd */
  async function resolveProject(cwd) {
    const dir = cwd === undefined ? undefined : await root.resolve(cwd);
    if (dir === null) {
      throw new DomainError(
        'bad_request',
        `"cwd" must be an existing directory inside ${root.path}`,
      );
    }
    return dir;
  }

  /** @param {string | undefined} cwd */
  async function scanSetup(cwd) {
    const dir = await resolveProject(cwd);
    return {
      resolveDir: root.resolver(),
      options: dir === undefined ? {} : { dir },
    };
  }

  /**
   * The second lookup is limited to the checked directory, so a copy of the same session id
   * kept under another project cannot be read instead.
   * @param {string} sessionId
   * @returns {Promise<PastSession | undefined>} undefined for an unknown session or one whose
   * directory is gone or outside the root
   */
  async function getPast(sessionId) {
    for (const source of sources) {
      const found = await source.info(sessionId);
      const real = found?.cwd ? await root.resolve(found.cwd) : null;
      const row = real === null ? undefined : await source.info(sessionId, real);
      if (real !== null && row) {
        return toPast(row, real, now());
      }
    }
    return undefined;
  }

  /**
   * @param {string} sessionId
   * @returns {Promise<PastSession>}
   * @throws {DomainError} not_found, as for a session that is gone or outside the root
   */
  async function requirePast(sessionId) {
    const session = await getPast(sessionId);
    if (!session) {
      throw new DomainError('not_found', 'No such session');
    }
    return session;
  }

  return {
    getPast,
    requirePast,
    /**
     * `nextOffset` counts the raw rows consumed, so rows that are filtered out (live sessions,
     * sessions outside the root) never shift the next page. A scan that hits HISTORY_MAX_SCAN
     * ends the page early with `hasMore`, possibly empty.
     * @param {{offset: number, limit: number, cwd?: string, exclude: Set<string>, archived?: ArchivedFilter}} page
     * @returns {Promise<import('../protocol.js').HistoryPage>}
     */
    async listPast({ offset, limit, cwd, exclude, archived = 'exclude' }) {
      const { resolveDir, options } = await scanSetup(cwd);
      /** @type {PastSession[]} */
      const sessions = [];
      let examined = 0;
      let hasMore = false;
      for await (const row of rows(options, offset, limit + 1 + exclude.size)) {
        if (examined === HISTORY_MAX_SCAN) {
          hasMore = true;
          break;
        }
        const skipped = exclude.has(row.sessionId) || !row.cwd || !matchesArchived(archived, row);
        const real = skipped ? null : await resolveDir(/** @type {string} */ (row.cwd));
        if (real !== null && sessions.length === limit) {
          hasMore = true;
          break;
        }
        examined += 1;
        if (real !== null) {
          sessions.push(toPast(row, real, now()));
        }
      }
      return { sessions, hasMore, nextOffset: offset + examined };
    },

    /**
     * The sessions a cleanup would act on, newest first. Sessions that may be open in a terminal
     * (recently active) are left alone, and so is every row past CLEANUP_MAX_SCAN. An age of 0
     * days means every session.
     * @param {{cwd?: string, olderThanDays: number, archived: ArchivedFilter, exclude: Set<string>, limit: number}} query
     * @returns {Promise<PastSession[]>}
     */
    async listOlderThan({ cwd, olderThanDays, archived, exclude, limit }) {
      const { resolveDir, options } = await scanSetup(cwd);
      const cutoff = now() - olderThanDays * MILLIS_PER_DAY;
      /** @type {PastSession[]} */
      const found = [];
      let examined = 0;
      for await (const row of rows(options, 0, CLEANUP_BATCH_SIZE)) {
        if (examined === CLEANUP_MAX_SCAN || found.length === limit) {
          break;
        }
        examined += 1;
        const skipped =
          exclude.has(row.sessionId) ||
          !row.cwd ||
          !matchesArchived(archived, row) ||
          now() - row.lastModified < RECENT_MS ||
          (olderThanDays > 0 && row.lastModified >= cutoff);
        const real = skipped ? null : await resolveDir(/** @type {string} */ (row.cwd));
        if (real !== null) {
          found.push(toPast(row, real, now()));
        }
      }
      return found;
    },

    /**
     * The source is only read, so a live or a recently active session can be forked.
     * @param {Transcript} transcript the transcript to copy
     * @param {string} upToMessageId the last message the copy keeps
     * @returns {Promise<string>} the id of the new session
     */
    async fork(transcript, upToMessageId) {
      const { fork } = sourceOf(transcript.harness);
      if (!fork) {
        throw new DomainError('bad_request', 'Sessions of this agent cannot be forked');
      }
      return fork(transcript.id, transcript.cwd, upToMessageId);
    },

    /**
     * @param {PastSession} session
     * @param {boolean} archived false unarchives
     */
    archive: (session, archived) =>
      sourceOf(session.harness).archive(session.id, session.cwd, archived),

    /** @param {PastSession} session */
    remove: (session) => sourceOf(session.harness).remove(session.id, session.cwd),

    /**
     * @param {Transcript} transcript
     * @param {string} title
     */
    rename: (transcript, title) =>
      sourceOf(transcript.harness).rename(transcript.id, title, transcript.cwd),

    /**
     * Concurrent callers for one session share a single read, and at most
     * MAX_CONCURRENT_HISTORY_LOADS reads run at once. The result is shared: callers copy, never edit.
     * @param {Transcript} transcript
     * @returns {Promise<HistoryEvents>}
     */
    loadHistoryEvents(transcript) {
      return shareInFlight(loading, keyOf(transcript), () => readHistoryEvents(transcript));
    },

    /**
     * Checked like an upload, since the transcript is a file anyone with the user's rights can edit.
     * @param {Transcript} transcript
     * @param {string} uuid of the user message
     * @param {number} index position among the images of that message
     * @returns {Promise<{mediaType: import('../protocol.js').ImageMediaType, bytes: Buffer} | null>}
     */
    async loadImage(transcript, uuid, index) {
      const messages = await readMessages(transcript);
      const image = sourceOf(transcript.harness).image(messages, uuid, index);
      if (!image || !isImageMediaType(image.mediaType)) {
        return null;
      }
      const bytes = decodeCanonicalBase64(image.data);
      if (
        bytes === null ||
        bytes.length > MAX_IMAGE_BYTES ||
        !matchesSignature(image.mediaType, bytes)
      ) {
        return null;
      }
      return { mediaType: image.mediaType, bytes };
    },

    /** Forget the cached project list: a session was opened, closed or deleted. */
    invalidateProjects() {
      projectsGeneration += 1;
      projectsCache = null;
    },

    /**
     * The scan reads every session file it lists, so the result is kept for a few seconds.
     * @param {Set<string>} exclude directories to leave out, typically the favorites
     * @returns {Promise<string[]>} distinct existing directories inside the root, most recent first
     */
    async recentProjects(exclude) {
      let cached = projectsCache;
      if (!cached || now() - cached.at >= RECENT_PROJECTS_CACHE_MS) {
        const generation = projectsGeneration;
        const { rows: found } = await newest({}, PROJECT_SCAN_SESSIONS);
        const resolveDir = root.resolver();
        const dirs = await Promise.all(
          [...new Set(found.flatMap((row) => (row.cwd ? [row.cwd] : [])))].map(resolveDir),
        );
        cached = {
          at: now(),
          dirs: [...new Set(dirs.filter((dir) => dir !== null))],
        };
        // A scan that started before an invalidation may have listed sessions that no longer exist
        if (generation === projectsGeneration) {
          projectsCache = cached;
        }
      }
      return cached.dirs.filter((dir) => !exclude.has(dir)).slice(0, MAX_RECENT_PROJECTS);
    },
  };
}
