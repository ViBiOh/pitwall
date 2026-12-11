import { randomBytes } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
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
    const handle = await open(temp, 'wx', PRIVATE_FILE_MODE);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (err) {
    await unlink(temp).catch(() => {});
    throw err;
  }
}
