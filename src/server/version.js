import { readFile } from 'node:fs/promises';

/** @returns {Promise<string>} */
export async function loadVersion() {
  const raw = await readFile(new URL('../../package.json', import.meta.url), 'utf8');
  return JSON.parse(raw).version;
}
