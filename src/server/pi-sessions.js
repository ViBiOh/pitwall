import { lstat, readdir, readFile, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { writePrivateFileAtomic } from './atomic-file.js';
import {
  PI_ARCHIVED_MAX,
  PI_HARNESS,
  PI_RENAME_TIMEOUT_MS,
  PI_SESSION_MAX_BYTES,
  PI_TITLE_MAX_CHARS,
  UUID_RE,
} from './constants.js';
import { DomainError, errorMessage, isErrno } from './errors.js';
import { piAgentDir } from './home.js';
import { createPiNormalizer, entryUuid, piImages } from './pi-normalize.js';
import { createPiRpc } from './pi-rpc.js';
import { isRecord } from './record.js';
import { readSmallFile } from './small-file.js';
import { statePaths } from './state-paths.js';
import { cleanText } from './text.js';

/** @typedef {import('./harness.js').HistorySource} HistorySource */
/** @typedef {import('./harness.js').SessionRow} SessionRow */
/** @typedef {Record<string, unknown>} PiRecord */
/** @typedef {import('./pi-normalize.js').PiHistoryEntry} PiHistoryEntry */
/** @typedef {{row: SessionRow, path: string}} Found */

// pi names a session file <timestamp>_<session id>.jsonl, and pitwall reads the ones whose id is a UUID
const FILE_RE = /^[^_]+_([0-9a-f-]{36})\.jsonl$/i;

/** @param {unknown} value */
const textOf = (value) => (typeof value === 'string' ? value : '');

/** @param {unknown} value */
function timeOf(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}

/**
 * @param {string} text
 * @returns {unknown} undefined for text that is not JSON
 */
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** @param {string} text */
function parseLine(text) {
  const record = parseJson(text);
  return isRecord(record) ? record : null;
}

/**
 * @param {string} text
 * @returns {{header: PiRecord | null, entries: PiRecord[]}}
 */
function parseFile(text) {
  const [first = '', ...rest] = text.split('\n');
  const header = parseLine(first);
  /** @type {PiRecord[]} */
  const entries = [];
  for (const line of rest) {
    const entry = line.trim() === '' ? null : parseLine(line);
    if (entry && typeof entry.id === 'string') {
      entries.push(entry);
    }
  }
  return { header: header?.type === 'session' ? header : null, entries };
}

/** @param {PiRecord} message */
function promptOf(message) {
  if (typeof message.content === 'string') {
    return message.content;
  }
  const blocks = Array.isArray(message.content) ? message.content.filter(isRecord) : [];
  return blocks.map((block) => (block.type === 'text' ? textOf(block.text) : '')).join(' ');
}

/**
 * The entries of the branch pi carries on: from the last entry of the file up to the root.
 * @param {PiRecord[]} entries
 * @returns {PiRecord[]}
 */
function currentBranch(entries) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  /** @type {PiRecord[]} */
  const branch = [];
  const seen = new Set();
  let cursor = entries.at(-1);
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    branch.push(cursor);
    cursor = typeof cursor.parentId === 'string' ? byId.get(cursor.parentId) : undefined;
  }
  return branch.reverse();
}

/**
 * @param {string} value
 * @param {string} home
 * @returns {string | null} an absolute path, or null for a relative one pi would read elsewhere
 */
function expandHome(value, home) {
  if (value === '~' || value.startsWith('~/')) {
    return join(home, value.slice(1));
  }
  return isAbsolute(value) ? value : null;
}

/**
 * The past sessions of pi, read from its session files. pi has no archive, so pitwall keeps the
 * archived ids in its state directory, and a rename runs pi itself so that pi writes its own format.
 * @param {object} deps
 * @param {Record<string, string | undefined>} deps.env
 * @param {string} deps.home
 * @param {string} deps.stateDir
 * @param {string} deps.piPath
 * @param {import('./pi-harness.js').SpawnPi} deps.spawnPi
 * @param {() => number} deps.now
 * @param {import('./log.js').Logger} deps.log
 * @param {ReadonlyMap<string, number>} deps.sentAt the time pi stamped on a message a live session sent with images, by the uuid of its user event
 * @returns {HistorySource}
 */
export function createPiSessions({ env, home, stateDir, piPath, spawnPi, now, log, sentAt }) {
  /** @type {Promise<string> | null} */
  let sessionsDir = null;
  /** @type {Map<string, {mtimeMs: number, size: number, row: SessionRow | null}>} */
  let cache = new Map();
  /** @type {Promise<Set<string>> | null} */
  let archived = null;
  /** @type {Promise<void>} */
  let saving = Promise.resolve();
  const archivedFile = statePaths(stateDir).piArchived;

  // Where pi itself looks, in its own order; a sessionDir set by a project is not followed
  async function locateSessionsDir() {
    const fromEnv = env.PI_CODING_AGENT_SESSION_DIR
      ? expandHome(env.PI_CODING_AGENT_SESSION_DIR, home)
      : null;
    if (fromEnv) {
      return fromEnv;
    }
    const agentDir = piAgentDir(env, home);
    const settings = parseLine((await readSmallFile(join(agentDir, 'settings.json'), log)) ?? '');
    const fromSettings =
      typeof settings?.sessionDir === 'string' ? expandHome(settings.sessionDir, home) : null;
    return fromSettings ?? join(agentDir, 'sessions');
  }

  function findSessionsDir() {
    sessionsDir ??= locateSessionsDir();
    return sessionsDir;
  }

  function loadArchived() {
    archived ??= readFile(archivedFile, 'utf8').then(
      (text) => {
        const ids = parseJson(text);
        if (!Array.isArray(ids)) {
          log.warn(`ignoring ${archivedFile}: not a list of session ids`);
          return new Set();
        }
        return new Set(ids.filter((value) => typeof value === 'string' && UUID_RE.test(value)));
      },
      (err) => {
        if (!isErrno(err, 'ENOENT')) {
          log.warn(`ignoring ${archivedFile}: ${errorMessage(err)}`);
        }
        return new Set();
      },
    );
    return archived;
  }

  /**
   * @param {string} path
   * @param {string} sessionId
   * @param {Set<string>} archivedIds
   * @returns {Promise<SessionRow | null>}
   */
  async function rowOf(path, sessionId, archivedIds) {
    const stats = await lstat(path).catch(() => null);
    if (!stats?.isFile() || stats.size > PI_SESSION_MAX_BYTES) {
      return null;
    }
    const cached = cache.get(path);
    let row = cached?.row ?? null;
    if (cached?.mtimeMs !== stats.mtimeMs || cached.size !== stats.size) {
      const { header, entries } = parseFile(await readFile(path, 'utf8').catch(() => ''));
      const valid = header?.id === sessionId && typeof header.cwd === 'string';
      row = valid ? summarize(header, entries, stats.mtimeMs) : null;
      cache.set(path, { mtimeMs: stats.mtimeMs, size: stats.size, row });
    }
    return row && { ...row, archived: archivedIds.has(sessionId) };
  }

  /**
   * @param {PiRecord} header
   * @param {PiRecord[]} entries
   * @param {number} mtimeMs
   * @returns {SessionRow}
   */
  function summarize(header, entries, mtimeMs) {
    let name = '';
    let prompt = '';
    let lastActivity = 0;
    for (const entry of entries) {
      if (entry.type === 'session_info') {
        name = textOf(entry.name);
      }
      const message = entry.type === 'message' && isRecord(entry.message) ? entry.message : null;
      if (message) {
        lastActivity = Math.max(lastActivity, timeOf(entry.timestamp) ?? 0);
        if (prompt === '' && message.role === 'user') {
          prompt = promptOf(message);
        }
      }
    }
    const createdAt = timeOf(header.timestamp);
    return {
      sessionId: textOf(header.id),
      harness: PI_HARNESS,
      cwd: textOf(header.cwd),
      title: cleanText(name || prompt, PI_TITLE_MAX_CHARS),
      lastModified: lastActivity || createdAt || mtimeMs,
      createdAt,
      gitBranch: null,
      archived: false,
    };
  }

  /**
   * Every session file pi wrote, newest first. Symbolic links are not followed.
   * @returns {Promise<Found[]>}
   */
  async function scan() {
    const dir = await findSessionsDir();
    const projects = await readdir(dir, { withFileTypes: true }).catch(() => []);
    /** @type {{path: string, sessionId: string}[]} */
    const files = [];
    for (const project of projects.filter((entry) => entry.isDirectory())) {
      const names = await readdir(join(dir, project.name), { withFileTypes: true }).catch(() => []);
      for (const file of names.filter((entry) => entry.isFile())) {
        const sessionId = FILE_RE.exec(file.name)?.[1];
        if (sessionId && UUID_RE.test(sessionId)) {
          files.push({ path: join(dir, project.name, file.name), sessionId });
        }
      }
    }
    const archivedIds = await loadArchived();
    const rows = await Promise.all(
      files.map(async ({ path, sessionId }) => {
        const row = await rowOf(path, sessionId, archivedIds);
        return row && { row, path };
      }),
    );
    // Files gone since the last scan leave the cache
    const kept = new Set(files.map(({ path }) => path));
    cache = new Map([...cache].filter(([path]) => kept.has(path)));
    return rows
      .filter((found) => found !== null)
      .sort(
        (a, b) =>
          b.row.lastModified - a.row.lastModified || a.row.sessionId.localeCompare(b.row.sessionId),
      );
  }

  /**
   * pitwall names a directory by its real path, which pi records as the working directory it
   * started in, so a recorded path is resolved only when it differs.
   * @param {string} sessionId
   * @param {string} [dir]
   * @returns {Promise<Found | undefined>}
   */
  async function find(sessionId, dir) {
    for (const found of (await scan()).filter(({ row }) => row.sessionId === sessionId)) {
      const cwd = /** @type {string} */ (found.row.cwd);
      if (dir === undefined || cwd === dir || (await realpath(cwd).catch(() => null)) === dir) {
        return found;
      }
    }
    return undefined;
  }

  /**
   * @param {string} sessionId
   * @param {string} dir
   * @returns {Promise<Found>}
   */
  async function mustFind(sessionId, dir) {
    const found = await find(sessionId, dir);
    if (!found) {
      throw new DomainError('not_found', 'No such session');
    }
    return found;
  }

  /** @param {(ids: Set<string>) => void} change */
  // One change at a time, so that two concurrent changes never write over each other
  function saveArchived(change) {
    const saved = saving.then(async () => {
      const ids = new Set(await loadArchived());
      change(ids);
      const existing = new Set((await scan()).map(({ row }) => row.sessionId));
      const kept = [...ids].filter((sessionId) => existing.has(sessionId)).slice(-PI_ARCHIVED_MAX);
      await writePrivateFileAtomic(archivedFile, JSON.stringify(kept));
      archived = Promise.resolve(new Set(kept));
    });
    saving = saved.catch(() => {});
    return saved;
  }

  /**
   * pi writes the name itself, from a pi started without extensions for that one command.
   * @param {string} path
   * @param {string} cwd
   * @param {string} title
   */
  async function renameWithPi(path, cwd, title) {
    const child = spawnPi(
      piPath,
      [
        '--mode',
        'rpc',
        '--offline',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--session',
        path,
      ],
      { cwd, env },
    );
    const rpc = createPiRpc({ child, onStderr: () => {} });
    void (async () => {
      try {
        for await (const _record of rpc.events) {
          // Nothing pi sends besides the answer matters here
        }
      } catch {
        // The answer reports the failure
      }
    })();
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    try {
      await Promise.race([
        rpc.request({ type: 'set_session_name', name: title }),
        new Promise((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('pi did not rename the session in time')),
            PI_RENAME_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
      rpc.close();
    }
  }

  return {
    harness: PI_HARNESS,

    async list({ dir, limit }) {
      return (await scan())
        .filter(({ row }) => dir === undefined || row.cwd === dir)
        .slice(0, limit)
        .map(({ row }) => row);
    },

    async info(sessionId, dir) {
      return (await find(sessionId, dir))?.row;
    },

    async read(sessionId, dir) {
      const { path } = await mustFind(sessionId, dir);
      const { entries } = parseFile(await readFile(path, 'utf8'));
      return currentBranch(entries).flatMap((entry) => {
        const entryId = textOf(entry.id);
        if (entry.type === 'message' && isRecord(entry.message)) {
          return [{ entryId, message: entry.message }];
        }
        return entry.type === 'custom_message'
          ? [
              {
                entryId,
                message: { role: 'custom', content: entry.content, display: entry.display },
              },
            ]
          : [];
      });
    },

    outputs: (entries) =>
      createPiNormalizer({ now, onIgnored: () => {} }).history(
        /** @type {PiHistoryEntry[]} */ (entries),
      ),

    image(entries, uuid, index) {
      const time = sentAt.get(uuid);
      const found = /** @type {PiHistoryEntry[]} */ (entries).find(
        ({ entryId, message }) =>
          isRecord(message) &&
          message.role === 'user' &&
          (entryUuid(entryId) === uuid || (time !== undefined && message.timestamp === time)),
      );
      return found ? piImages(/** @type {PiRecord} */ (found.message).content)[index] : undefined;
    },

    async archive(sessionId, dir, archive) {
      await mustFind(sessionId, dir);
      await saveArchived((ids) => (archive ? ids.add(sessionId) : ids.delete(sessionId)));
    },

    async remove(sessionId, dir) {
      const { path } = await mustFind(sessionId, dir);
      const base = await realpath(await findSessionsDir());
      const real = await realpath(path);
      const stats = await lstat(path);
      if (!stats.isFile() || !real.startsWith(`${base}${sep}`)) {
        throw new DomainError('not_found', 'No such session');
      }
      await unlink(path);
      cache.delete(path);
      if ((await loadArchived()).has(sessionId)) {
        await saveArchived((ids) => ids.delete(sessionId));
      }
    },

    async rename(sessionId, title, dir) {
      const { path } = await mustFind(sessionId, dir);
      await renameWithPi(path, dir, title);
    },

    fork: null,
  };
}
