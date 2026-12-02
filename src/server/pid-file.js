import { execFile } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { writePrivateFileAtomic } from './atomic-file.js';
import { PID_FILE_NAME } from './constants.js';

const run = promisify(execFile);

/** @typedef {{pid: number, start: string | null, bin: string, instance: string | null}} PidRecord */
/** @typedef {{state: 'none'} | {state: 'running', pid: number} | {state: 'stale', pid: number | null}} ServerPid */
/** @typedef {{bin: string, instance: string | null}} Identity this checkout's entry point and the instance whose state directory is read */

const PROC_STAT_START_INDEX = 19;
const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id';

/** @param {string} stateDir */
export const pidFilePath = (stateDir) => join(stateDir, PID_FILE_NAME);

/**
 * @param {unknown} err
 * @returns {boolean}
 */
const isMissing = (err) => /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT';

/**
 * A token that changes when the pid is given to another process: where /proc has it, the boot
 * and the start tick of the process, else what ps says.
 * @param {number} pid
 * @returns {Promise<string | null>} null when there is no such process or it cannot be read
 */
export async function readStartTime(pid) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    // The command name sits in parentheses and may hold spaces or parentheses itself
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[PROC_STAT_START_INDEX];
    const boot = (await readFile(BOOT_ID_FILE, 'utf8')).trim();
    return ticks ? `${boot}/${ticks}` : null;
  } catch {
    // no /proc on this system, or no such process: ps answers either way
  }
  try {
    const started = (await run('ps', ['-o', 'lstart=', '-p', String(pid)])).stdout.trim();
    return started === '' ? null : started;
  } catch {
    return null;
  }
}

/**
 * @param {string} stateDir
 * @param {Identity & {pid?: number, startTime?: (pid: number) => Promise<string | null>}} identity
 */
export async function writePidFile(
  stateDir,
  { bin, instance, pid = process.pid, startTime = readStartTime },
) {
  /** @type {PidRecord} */
  const record = { pid, start: await startTime(pid), bin, instance };
  await writePrivateFileAtomic(pidFilePath(stateDir), `${JSON.stringify(record)}\n`);
}

/**
 * @param {string} text
 * @returns {PidRecord | null}
 */
function parseRecord(text) {
  try {
    const record = JSON.parse(text);
    const valid =
      Number.isInteger(record.pid) &&
      record.pid > 0 &&
      (record.start === null || typeof record.start === 'string') &&
      typeof record.bin === 'string' &&
      (record.instance === null || typeof record.instance === 'string');
    return valid ? record : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} stateDir
 * @returns {Promise<{record: PidRecord | null} | null>} null when there is no file
 */
async function readRecord(stateDir) {
  try {
    return { record: parseRecord(await readFile(pidFilePath(stateDir), 'utf8')) };
  } catch (err) {
    if (isMissing(err)) {
      return null;
    }
    throw err;
  }
}

/**
 * Only a file that still names `pid` is removed: a newer server may own it by now.
 * @param {string} stateDir
 * @param {number} [pid]
 */
export async function removePidFile(stateDir, pid = process.pid) {
  const found = await readRecord(stateDir);
  if (found?.record?.pid === pid) {
    await unlink(pidFilePath(stateDir)).catch((err) => {
      if (!isMissing(err)) {
        throw err;
      }
    });
  }
}

/**
 * A pid file is trusted only while the process that has the pid started when the server wrote
 * it, from this checkout's entry point and for this instance. Anything else is stale: the pid
 * may have been reused, and nothing may be signalled on its word.
 * @param {string} stateDir
 * @param {Identity & {startTime?: (pid: number) => Promise<string | null>}} identity
 * @returns {Promise<ServerPid>}
 */
export async function readServerPid(stateDir, { bin, instance, startTime = readStartTime }) {
  const found = await readRecord(stateDir);
  if (found === null) {
    return { state: 'none' };
  }
  const { record } = found;
  if (record === null) {
    return { state: 'stale', pid: null };
  }
  const ours =
    record.start !== null &&
    record.bin === bin &&
    record.instance === instance &&
    (await startTime(record.pid)) === record.start;
  return ours ? { state: 'running', pid: record.pid } : { state: 'stale', pid: record.pid };
}
