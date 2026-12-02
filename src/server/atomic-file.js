import { randomBytes } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { PRIVATE_FILE_MODE, RANDOM_ID_BYTES } from './constants.js';

/**
 * Replaces `file` in one step, so a reader never sees half of it, with a private file. A failure
 * leaves no temporary file behind.
 * @param {string} file
 * @param {string} content
 */
export async function writePrivateFileAtomic(file, content) {
  const temp = `${file}.${randomBytes(RANDOM_ID_BYTES).toString('hex')}.tmp`;
  try {
    await writeFile(temp, content, { mode: PRIVATE_FILE_MODE, flag: 'wx' });
    await rename(temp, file);
  } catch (err) {
    await unlink(temp).catch(() => {});
    throw err;
  }
}
