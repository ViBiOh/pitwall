import { readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { GIT_BRANCH_MAX_CHARS, GIT_FILE_MAX_BYTES, GIT_SHORT_SHA_CHARS } from './constants.js';
import { cleanText } from './text.js';

const GITDIR_RE = /^gitdir: (.+)$/m;
const REF_RE = /^ref: (?:refs\/heads\/)?(.+)$/;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * Only regular files of a bounded size are read, so a FIFO or a huge file named like a git file
 * cannot stall or flood the server.
 * @param {string} path
 * @returns {Promise<string | null>}
 */
async function readSmallFile(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > GIT_FILE_MAX_BYTES) {
    return null;
  }
  return readFile(path, 'utf8');
}

/**
 * The search goes above the session directory, since a repository may start above the root.
 * @param {string} start
 * @returns {Promise<string | null>}
 */
async function findGitDir(start) {
  let dir = start;
  for (;;) {
    const dotGit = join(dir, '.git');
    const info = await stat(dotGit).catch(() => null);
    if (info?.isDirectory()) {
      return dotGit;
    }
    if (info?.isFile()) {
      const pointer = GITDIR_RE.exec((await readSmallFile(dotGit)) ?? '');
      return pointer ? resolve(dir, pointer[1].trim()) : null;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

/**
 * @param {string} cwd
 * @returns {Promise<string | null>} the branch, a short commit id when HEAD is detached, null outside a repository
 */
export async function readGitBranch(cwd) {
  try {
    const gitDir = await findGitDir(cwd);
    const head = gitDir === null ? null : (await readSmallFile(join(gitDir, 'HEAD')))?.trim();
    if (!head) {
      return null;
    }
    const ref = REF_RE.exec(head);
    if (ref) {
      return cleanText(ref[1], GIT_BRANCH_MAX_CHARS) || null;
    }
    return SHA_RE.test(head) ? head.slice(0, GIT_SHORT_SHA_CHARS) : null;
  } catch {
    return null;
  }
}
