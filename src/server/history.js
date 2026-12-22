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
  UNTITLED_SESSION,
} from './constants.js';
import { DomainError } from './errors.js';
import { EventLog } from './event-log.js';
import { decodeCanonicalBase64, matchesSignature } from './images.js';
import { createNormalizer, inlineImages } from './normalize.js';

/** @typedef {import('./sdk.js').Agent} Agent */
/** @typedef {typeof import('./project-root.js').createProjectRoot} CreateProjectRoot */
/** @typedef {import('../protocol.js').PastSession} PastSession */
/** @typedef {import('../protocol.js').ArchivedFilter} ArchivedFilter */
/** @typedef {Awaited<ReturnType<Agent['listSessions']>>[number]} SessionInfo */
/** @typedef {{events: import('../protocol.js').SessionEvent[], trimmed: boolean}} HistoryEvents */

/**
 * @param {SessionInfo} info
 * @param {string} cwd
 * @param {number} now
 * @returns {PastSession}
 */
function toPast(info, cwd, now) {
  return {
    id: info.sessionId,
    cwd,
    title: info.customTitle || info.summary || info.firstPrompt || UNTITLED_SESSION,
    lastModified: info.lastModified,
    createdAt: info.createdAt ?? null,
    gitBranch: info.gitBranch ?? null,
    recentlyActive: now - info.lastModified < RECENT_MS,
    archived: info.archived === true,
  };
}

/**
 * @param {ArchivedFilter} filter
 * @param {SessionInfo} info
 */
const matchesArchived = (filter, info) =>
  filter === 'include' || (filter === 'only') === (info.archived === true);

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

/**
 * @param {{agent: Agent, root: ReturnType<CreateProjectRoot>, now?: () => number}} deps
 */
export function createHistory({ agent, root, now = Date.now }) {
  /** @type {{at: number, dirs: string[]} | null} */
  let projectsCache = null;
  let projectsGeneration = 0;
  /** @type {Map<string, Promise<HistoryEvents>>} */
  const loading = new Map();
  /** @type {Map<string, ReturnType<Agent['getSessionMessages']>>} */
  const readingMessages = new Map();
  /** @type {(() => void)[]} */
  const loadQueue = [];
  let loadsRunning = 0;

  /**
   * Rows come in batches so that rows filtered out never shorten a page. Every call lists again
   * from `offset` and the batch doubles each time, because Claude Code reads every row before
   * the offset: asking for the next slice instead would cost more with each call.
   * @param {Parameters<Agent['listSessions']>[0]} options
   * @param {number} offset
   * @param {number} firstBatch
   * @returns {AsyncGenerator<SessionInfo>}
   */
  async function* rows(options, offset, firstBatch) {
    let seen = 0;
    for (let size = firstBatch; ; size *= 2) {
      const batch = await agent.listSessions({ ...options, limit: size, offset });
      yield* batch.slice(seen);
      if (batch.length < size) {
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
   * Concurrent image requests for one session share a single transcript read.
   * @param {string} sessionId
   * @param {string} dir
   */
  function readMessages(sessionId, dir) {
    return shareInFlight(readingMessages, `${sessionId}\0${dir}`, async () => {
      const release = await acquireLoad();
      try {
        return await agent.getSessionMessages(sessionId, { dir });
      } finally {
        release();
      }
    });
  }

  /**
   * @param {string} sessionId
   * @param {string} dir
   * @returns {Promise<HistoryEvents>}
   */
  async function readHistoryEvents(sessionId, dir) {
    const release = await acquireLoad();
    try {
      const messages = await agent.getSessionMessages(sessionId, { dir });
      const normalizer = createNormalizer({ mode: 'history' });
      const log = new EventLog({
        maxEvents: EVENT_LOG_MAX_EVENTS,
        maxBytes: EVENT_LOG_MAX_BYTES,
        now: () => 0,
      });
      for (const message of messages.slice(-HISTORY_MAX_MESSAGES)) {
        if (message.type === 'system') {
          continue;
        }
        // Whole, as it carries fields SessionMessage does not declare, which tell a typed prompt
        // from a message the SDK injected
        const outputs = normalizer.push(
          /** @type {import('./normalize.js').ApiMessage} */ (message),
        );
        for (const output of outputs) {
          if (output.kind === 'event') {
            log.append(output.event);
          }
        }
      }
      return {
        events: log.all(),
        trimmed: messages.length > HISTORY_MAX_MESSAGES || log.evictedThrough > 0,
      };
    } finally {
      release();
    }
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
      options: dir === undefined ? {} : { dir, includeWorktrees: false },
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
    const found = await agent.getSessionInfo(sessionId);
    const real = found?.cwd ? await root.resolve(found.cwd) : null;
    if (real === null) {
      return undefined;
    }
    const info = await agent.getSessionInfo(sessionId, { dir: real });
    return info ? toPast(info, real, now()) : undefined;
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
      for await (const info of rows(options, offset, limit + 1 + exclude.size)) {
        if (examined === HISTORY_MAX_SCAN) {
          hasMore = true;
          break;
        }
        const skipped =
          exclude.has(info.sessionId) || !info.cwd || !matchesArchived(archived, info);
        const real = skipped ? null : await resolveDir(/** @type {string} */ (info.cwd));
        if (real !== null && sessions.length === limit) {
          hasMore = true;
          break;
        }
        examined += 1;
        if (real !== null) {
          sessions.push(toPast(info, real, now()));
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
      for await (const info of rows(options, 0, CLEANUP_BATCH_SIZE)) {
        if (examined === CLEANUP_MAX_SCAN || found.length === limit) {
          break;
        }
        examined += 1;
        const skipped =
          exclude.has(info.sessionId) ||
          !info.cwd ||
          !matchesArchived(archived, info) ||
          now() - info.lastModified < RECENT_MS ||
          (olderThanDays > 0 && info.lastModified >= cutoff);
        const real = skipped ? null : await resolveDir(/** @type {string} */ (info.cwd));
        if (real !== null) {
          found.push(toPast(info, real, now()));
        }
      }
      return found;
    },

    /**
     * The source is only read, so a live or a recently active session can be forked.
     * @param {string} sessionId the transcript to copy
     * @param {string} dir its real directory
     * @param {string} upToMessageId the last message the copy keeps
     * @returns {Promise<string>} the id of the new session
     */
    async fork(sessionId, dir, upToMessageId) {
      const forked = await agent.forkSession(sessionId, { dir, upToMessageId });
      return forked.sessionId;
    },

    /**
     * Concurrent callers for one session share a single read, and at most
     * MAX_CONCURRENT_HISTORY_LOADS reads run at once. The result is shared: callers copy, never edit.
     * @param {string} sessionId
     * @param {string} dir the real path that getPast returned for this session
     * @returns {Promise<HistoryEvents>}
     */
    loadHistoryEvents(sessionId, dir) {
      return shareInFlight(loading, `${sessionId}\0${dir}`, () =>
        readHistoryEvents(sessionId, dir),
      );
    },

    /**
     * Checked like an upload, since the transcript is a file anyone with the user's rights can edit.
     * @param {string} sessionId
     * @param {string} dir the real path of the session directory
     * @param {string} uuid of the user message
     * @param {number} index position among the images of that message
     * @returns {Promise<{mediaType: import('../protocol.js').ImageMediaType, bytes: Buffer} | null>}
     */
    async loadImage(sessionId, dir, uuid, index) {
      const messages = await readMessages(sessionId, dir);
      const message = messages.find((entry) => entry.type === 'user' && entry.uuid === uuid);
      const image = message ? inlineImages(message.message)[index] : undefined;
      if (!image) {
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
        const found = await agent.listSessions({ limit: PROJECT_SCAN_SESSIONS });
        const resolveDir = root.resolver();
        const dirs = await Promise.all(
          [...new Set(found.flatMap((info) => (info.cwd ? [info.cwd] : [])))].map(resolveDir),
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
