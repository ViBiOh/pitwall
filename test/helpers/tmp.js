import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

/** @returns {Promise<string>} a real path, as the server compares real paths */
const makeDir = async () => realpath(await mkdtemp(join(tmpdir(), 'pw-test-')));

/** @param {import('node:test').TestContext} t */
export async function makeTmpDir(t) {
  const dir = await makeDir();
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * One directory for a whole test file, removed after its last test.
 * @returns {Promise<string>}
 */
export async function makeFileTmpDir() {
  const dir = await makeDir();
  after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * @param {import('node:test').TestContext} t
 * @param {string[]} [extraListed]
 * @returns {Promise<string>} a web root holding files.json and the files it lists
 */
export async function makeWebRoot(t, extraListed = []) {
  const root = await makeTmpDir(t);
  const files = {
    'index.html': '<!doctype html><title>x</title>',
    'styles.css': 'body{}',
    'js/main.js': 'export {};',
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  };
  await mkdir(join(root, 'js'));
  for (const [name, body] of Object.entries(files)) {
    await writeFile(join(root, name), body);
  }
  await writeFile(
    join(root, 'files.json'),
    JSON.stringify([...Object.keys(files), ...extraListed]),
  );
  return root;
}
