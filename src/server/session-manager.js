import { randomUUID } from 'node:crypto';
import {
  CLAUDE_HARNESS,
  MAX_SESSIONS,
  RESTORE_SETTLE_MS,
  SUMMARY_COALESCE_MS,
  UNSTARTED_IDLE_MS,
} from './constants.js';
import { DomainError, errorMessage } from './errors.js';
import { readGitBranch } from './git-branch.js';
import { createListeners } from './listeners.js';
import { createQuota } from './quota.js';
import { LiveSession } from './session.js';
import { createShellRunner } from './shell.js';
import { shortId } from './text.js';

/** @typedef {import('./harness.js').Harness} Harness */
/** @typedef {import('./log.js').Logger} Logger */
/** @typedef {import('../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../protocol.js').EffortLevel} EffortLevel */
/** @typedef {import('../protocol.js').ImageAttachment} ImageAttachment */
/** @typedef {import('../protocol.js').FileAttachment} FileAttachment */

/**
 * @param {object} deps
 * @param {Harness[]} deps.harnesses
 * @param {{cwd: string, permissionMode: PermissionMode, effort: EffortLevel, defaultHarness: import('./constants.js').HarnessId | null}} deps.config
 * @param {Record<string, string | undefined>} deps.env
 * @param {ReturnType<typeof import('./history.js').createHistory>} deps.history
 * @param {ReturnType<typeof import('./project-root.js').createProjectRoot>} deps.root
 * @param {string[]} deps.secrets values the session trace must never show
 * @param {Logger} deps.log
 * @param {() => number} [deps.now]
 * @param {(cwd: string) => Promise<string | null>} [deps.readBranch]
 * @param {import('./shell.js').CreateShellRunner} [deps.createShell] runs the `!` commands of a session
 * @param {(entries: import('./live-list.js').LiveEntry[]) => void} [deps.onLive] told of the sessions to resume after a restart
 * @param {number} [deps.restoreSettleMs] the wait after the first restored session, before the others
 * @param {number} [deps.unstartedIdleMs] how long a session nothing was sent to lives without a stream following it
 */
export function createSessionManager({
  harnesses,
  config,
  env,
  history,
  root,
  secrets,
  log,
  now = Date.now,
  readBranch = readGitBranch,
  createShell = createShellRunner,
  onLive = () => {},
  restoreSettleMs = RESTORE_SETTLE_MS,
  unstartedIdleMs = UNSTARTED_IDLE_MS,
}) {
  /** @type {Map<string, LiveSession>} */
  const sessions = new Map();
  /** @type {Set<string>} sessions started by restore, kept in the saved list even once failed */
  const restoredIds = new Set();
  /** @type {import('./listeners.js').Listeners<[import('../protocol.js').SessionsData]>} */
  const subscribers = createListeners();
  /** @type {Set<string>} past sessions that a resume or a delete is working on */
  const locked = new Set();
  let closed = false;
  let historyRevision = 0;
  /** @type {Map<string, number>} streams following each session */
  const watchers = new Map();
  /** @type {Map<string, ReturnType<typeof setTimeout>>} */
  const idleTimers = new Map();
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  /** @type {(() => void) | null} ends the wait of a restore early */
  let wakeRestore = null;
  const quota = createQuota({ onChange: notify });
  const byId = new Map(harnesses.map((harness) => [harness.info.id, harness]));

  /**
   * @param {string} [harnessId]
   * @returns {Harness}
   */
  function harnessOf(harnessId = config.defaultHarness ?? CLAUDE_HARNESS) {
    const harness = byId.get(harnessId);
    if (!harness) {
      throw new DomainError('bad_request', `No harness "${harnessId}" on this server`);
    }
    return harness;
  }

  /** @param {number} delay */
  function waitRestore(delay) {
    return new Promise((resolve) => {
      const restoreTimer = setTimeout(wake, delay);
      function wake() {
        clearTimeout(restoreTimer);
        wakeRestore = null;
        resolve(undefined);
      }
      wakeRestore = wake;
    });
  }

  function list() {
    return [...sessions.values()]
      .map((session) => session.summary())
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  function snapshot() {
    return { sessions: list(), historyRevision, quota: quota.current() };
  }

  // Stopping the server closes every session, and that must not empty the list. A restored session
  // that failed stays until it is closed: a sign in or network glitch at start is often transient.
  // One nothing was sent to has no transcript to resume
  function saveLive() {
    if (!closed) {
      onLive(
        [...sessions.values()]
          .filter((session) => session.started && (!session.failed || restoredIds.has(session.id)))
          .map((session) => session.liveEntry()),
      );
    }
  }

  /** @param {string} sessionId */
  function stopIdleTimer(sessionId) {
    clearTimeout(idleTimers.get(sessionId));
    idleTimers.delete(sessionId);
  }

  /**
   * @param {string} sessionId
   * @returns {boolean} the session exists, nothing was sent to it, and no stream follows it
   */
  function idleUnstarted(sessionId) {
    return sessions.get(sessionId)?.started === false && !watchers.has(sessionId);
  }

  // A tab closed on a new session never closes it, so a session nothing was sent to goes once no stream has followed it for a while
  /** @param {string} sessionId */
  function startIdleTimer(sessionId) {
    if (closed || !idleUnstarted(sessionId)) {
      return;
    }
    stopIdleTimer(sessionId);
    idleTimers.set(
      sessionId,
      setTimeout(() => {
        idleTimers.delete(sessionId);
        if (idleUnstarted(sessionId)) {
          log.info(`session ${shortId(sessionId)} closed: nothing sent to it`);
          remove(sessionId);
        }
      }, unstartedIdleMs).unref(),
    );
  }

  function changed() {
    notify();
    saveLive();
  }

  function notify() {
    if (timer || subscribers.size === 0) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      const data = snapshot();
      subscribers.emit(data);
    }, SUMMARY_COALESCE_MS);
  }

  /**
   * The agent may report another session id than the one a session started with, and its
   * transcript is then the one named by that id.
   * @param {string} transcriptId
   * @returns {LiveSession | undefined}
   */
  function findLive(transcriptId) {
    return (
      sessions.get(transcriptId) ??
      [...sessions.values()].find((session) => session.transcriptId === transcriptId)
    );
  }

  /**
   * @param {string | undefined} resume
   * @returns {LiveSession | undefined} the failed session that the new one replaces
   */
  function assertStartable(resume) {
    const existing = resume ? findLive(resume) : undefined;
    if (existing && !existing.failed) {
      throw new DomainError('already_live', 'Session is already live');
    }
    if (sessions.size - (existing ? 1 : 0) >= MAX_SESSIONS) {
      throw new DomainError('too_many_sessions', `At most ${MAX_SESSIONS} live sessions`);
    }
    return existing;
  }

  function assertOpen() {
    if (closed) {
      throw new DomainError('shutting_down', 'The server is shutting down');
    }
  }

  /**
   * @param {string} sessionId
   * @returns {() => void} releases the claim
   */
  function claim(sessionId) {
    if (locked.has(sessionId)) {
      throw new DomainError('session_busy', 'The session is being resumed or deleted');
    }
    locked.add(sessionId);
    return () => locked.delete(sessionId);
  }

  /**
   * Keeps a resume away from a past session while its transcript is archived or deleted, and the
   * other way round. Both checks and the claim happen in one tick.
   * @param {string} sessionId
   * @returns {() => void} releases the claim
   */
  function lock(sessionId) {
    if (findLive(sessionId)) {
      throw new DomainError('session_live', 'The session is open: close it first');
    }
    return claim(sessionId);
  }

  /** @param {string} sessionId */
  function remove(sessionId) {
    stopIdleTimer(sessionId);
    sessions.get(sessionId)?.close();
    sessions.delete(sessionId);
    history.invalidateProjects();
    changed();
  }

  /** @param {{harness?: string, permissionMode?: PermissionMode, resume?: string, prompt?: string, images?: ImageAttachment[], files?: FileAttachment[], shell?: boolean, cwd?: string, title?: string | null, model?: string | null, effort?: EffortLevel | null, costUsd?: number | null}} request  model is picked once the agent offers it, costUsd was spent before a restart, shown until the first turn ends; shell makes the prompt a `!` command; a resume takes the harness, cwd and title of the past session, except a restored session that a harness opening unwritten sessions never answered, which takes them from the request */
  async function create({
    harness: harnessId,
    permissionMode,
    resume,
    prompt,
    images = [],
    files = [],
    shell = false,
    cwd,
    title: requestTitle = null,
    model = null,
    effort = null,
    costUsd = null,
  }) {
    // Refused before any history or directory read; the same checks run again after them
    assertOpen();
    let harness = harnessOf(harnessId);
    assertStartable(resume);
    const release = resume ? claim(resume) : () => {};
    try {
      let title = requestTitle;
      let prefill = null;
      let sessionCwd = null;
      const past = resume ? await history.getPast(resume) : undefined;
      if (past) {
        harness = harnessOf(past.harness);
        title = past.title;
        sessionCwd = past.cwd;
        prefill = await history.loadHistoryEvents(past);
      } else if (resume && !(harness.opensUnwritten && cwd !== undefined)) {
        throw new DomainError('not_found', 'No such session');
      } else {
        sessionCwd = await root.resolve(cwd ?? config.cwd);
        if (sessionCwd === null) {
          throw new DomainError(
            'bad_request',
            `"cwd" must be an existing directory inside ${root.path}`,
          );
        }
      }
      assertOpen();
      // Checked again right before the spawn: the path may have been swapped while history loaded.
      if ((await root.resolve(sessionCwd)) !== sessionCwd) {
        throw new DomainError('bad_request', `The directory changed or left ${root.path}`);
      }
      // Another request may have taken the slot or the id, or the server may be closing, meanwhile.
      assertOpen();
      const replaced = assertStartable(resume);
      const sessionId = resume ?? randomUUID();
      const session = new LiveSession({
        sessionId,
        harness,
        cwd: sessionCwd,
        env,
        secrets,
        log,
        now,
        onChange: changed,
        quota,
        permissionMode: permissionMode ?? config.permissionMode,
        resume: resume !== undefined,
        readBranch,
        createShell,
        title,
        prefill,
        prompt: prompt ?? null,
        attachments: [...images, ...files],
        shell,
        model,
        effort: effort ?? config.effort,
        costUsd,
      });
      // Removed once the new session exists, so a constructor that throws keeps the old entry
      if (replaced) {
        remove(replaced.id);
      }
      sessions.set(sessionId, session);
      startIdleTimer(sessionId);
      history.invalidateProjects();
      log.info(`session ${shortId(sessionId)} created (mode=${session.summary().permissionMode})`);
      changed();
      return session;
    } finally {
      release();
    }
  }

  return {
    create,
    list,

    /** @param {string} sessionId */
    get: (sessionId) => sessions.get(sessionId),

    ids: () => new Set(sessions.keys()),

    /**
     * A stream following a session keeps it alive while nothing has been sent to it.
     * @param {string} sessionId
     * @returns {() => void} ends the watch
     */
    watch(sessionId) {
      watchers.set(sessionId, (watchers.get(sessionId) ?? 0) + 1);
      stopIdleTimer(sessionId);
      let watching = true;
      return () => {
        if (!watching) {
          return;
        }
        watching = false;
        const count = (watchers.get(sessionId) ?? 1) - 1;
        if (count > 0) {
          watchers.set(sessionId, count);
          return;
        }
        watchers.delete(sessionId);
        startIdleTimer(sessionId);
      };
    },

    lock,

    /**
     * @param {string} sessionId
     * @param {{unstarted?: boolean}} [options] unstarted: only while nothing was sent to it, which a send racing the close may change
     */
    close(sessionId, { unstarted = false } = {}) {
      const session = sessions.get(sessionId);
      if (!session) {
        return false;
      }
      if (unstarted && session.started) {
        throw new DomainError('session_started', 'Something was sent to the session');
      }
      restoredIds.delete(sessionId);
      remove(sessionId);
      return true;
    },

    closeAll() {
      closed = true;
      for (const sessionId of [...sessions.keys()]) {
        remove(sessionId);
      }
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      wakeRestore?.();
    },

    /**
     * Resumes the sessions that were live when the server last stopped. One that cannot be resumed
     * is left out, and so drops from the list; one that starts and then fails stays until closed. The others wait restoreSettleMs after the first
     * one restored. A restore cut short by closeAll would save only the
     * sessions it got to, so the caller releases the saved list only when this returns true.
     * @param {import('./live-list.js').LiveEntry[]} entries
     * @param {PermissionMode[]} permissionModes the modes a session may start in
     * @returns {Promise<boolean>} false when the manager closed meanwhile
     */
    async restore(entries, permissionModes) {
      let restored = 0;
      let waited = false;
      for (const { id, harness, cwd, title, permissionMode, model, effort, costUsd } of entries) {
        if (restored === 1 && !waited) {
          waited = true;
          await waitRestore(restoreSettleMs);
        }
        if (closed) {
          return false;
        }
        // Marked before the start, so a session that fails while it starts is kept already
        restoredIds.add(id);
        try {
          await create({
            resume: id,
            harness,
            ...(cwd !== null && { cwd }),
            title,
            permissionMode: permissionModes.includes(permissionMode) ? permissionMode : undefined,
            model,
            effort,
            costUsd,
          });
          restored += 1;
        } catch (err) {
          restoredIds.delete(id);
          log.warn(`session ${shortId(id)} not restored: ${errorMessage(err)}`);
        }
      }
      if (entries.length > 0) {
        log.info(`restored ${restored} of ${entries.length} live sessions`);
      }
      return !closed;
    },

    snapshot,

    bumpHistoryRevision() {
      historyRevision += 1;
      history.invalidateProjects();
      notify();
    },

    /** @param {(data: import('../protocol.js').SessionsData) => void} callback */
    onSummaries(callback) {
      return subscribers.add(callback);
    },
  };
}
