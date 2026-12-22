import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { UUID_RE } from './constants.js';
import { isErrno } from './errors.js';

/**
 * @param {string} path
 * @returns {Promise<import('node:fs').Stats | null>}
 */
async function lstatOrNull(path) {
  try {
    return await lstat(path);
  } catch (err) {
    if (isErrno(err, 'ENOENT')) {
      return null;
    }
    throw err;
  }
}

/**
 * Claude Code deletes the transcript of a session before its `{sessionId}/` subagent directory
 * and can fail on the second step. This removes that directory, only inside a project directory
 * of `projectsDir`, never through a symlink, and only once no transcript is left beside it.
 * @param {string} projectsDir
 * @param {string} sessionId
 * @returns {Promise<string[]>} the directories removed
 */
export async function removeLeftovers(projectsDir, sessionId) {
  if (!UUID_RE.test(sessionId)) {
    return [];
  }
  const projects = await readdir(projectsDir, { withFileTypes: true }).catch((err) => {
    if (isErrno(err, 'ENOENT')) {
      return [];
    }
    throw err;
  });
  /** @type {string[]} */
  const removed = [];
  for (const project of projects) {
    if (!project.isDirectory()) {
      continue;
    }
    const base = join(projectsDir, project.name);
    const leftover = join(base, sessionId);
    const [stats, transcript] = await Promise.all([
      lstatOrNull(leftover),
      lstatOrNull(join(base, `${sessionId}.jsonl`)),
    ]);
    if (stats?.isDirectory() && transcript === null) {
      await rm(leftover, { recursive: true });
      removed.push(leftover);
    }
  }
  return removed;
}
