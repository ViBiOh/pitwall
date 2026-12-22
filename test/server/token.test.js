import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { isAuthorized, loadToken, resolveToken } from '../../src/server/token.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { createRecordingLogger } from '../helpers/log.js';

const TOKEN = 'A'.repeat(43);

/**
 * @param {string} dir
 * @param {Parameters<typeof resolveToken>[1]} [options]
 */
async function loadOrCreateToken(dir, options) {
  const { token, persist } = await resolveToken(dir, options);
  await persist();
  return token;
}

test('isAuthorized', async (t) => {
  /** @type {Record<string, [string | undefined, boolean]>} */
  const cases = {
    'correct token': [`Bearer ${TOKEN}`, true],
    'missing header': [undefined, false],
    'wrong token': [`Bearer ${'B'.repeat(43)}`, false],
    'lowercase scheme': [`bearer ${TOKEN}`, false],
    'extra space': [`Bearer  ${TOKEN}`, false],
    'trailing space': [`Bearer ${TOKEN} `, false],
    'trailing newline': [`Bearer ${TOKEN}\n`, false],
    'empty header': ['', false],
    'scheme only': ['Bearer ', false],
    'token too long': [`Bearer ${TOKEN}A`, false],
    'token too short': [`Bearer ${TOKEN.slice(1)}`, false],
    'wrong scheme': [`Basic ${TOKEN}`, false],
    'illegal characters': [`Bearer ${'+'.repeat(43)}`, false],
  };
  for (const [name, [header, expected]] of Object.entries(cases)) {
    await t.test(name, () => assert.equal(isAuthorized(header, TOKEN), expected));
  }
});

test('loadOrCreateToken creates a 0600 token and reuses it', async (t) => {
  const dir = await makeTmpDir(t);
  const first = await loadOrCreateToken(dir);
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await stat(join(dir, 'token'))).mode & 0o777, 0o600);
  assert.equal(await loadOrCreateToken(dir), first);
  assert.equal(await loadToken(dir), first);
});

test('loadOrCreateToken with rotate replaces the token', async (t) => {
  const dir = await makeTmpDir(t);
  const first = await loadOrCreateToken(dir);
  const second = await loadOrCreateToken(dir, { rotate: true });
  assert.notEqual(second, first);
  assert.equal(await loadToken(dir), second);
});

test('loadOrCreateToken tightens a group readable file and warns', async (t) => {
  const dir = await makeTmpDir(t);
  const token = await loadOrCreateToken(dir);
  await chmod(join(dir, 'token'), 0o640);
  const { log, warnings } = createRecordingLogger();
  assert.equal(await loadOrCreateToken(dir, { log }), token);
  assert.equal((await stat(join(dir, 'token'))).mode & 0o777, 0o600);
  assert.equal(warnings.length, 1);
});

test('loadOrCreateToken rejects malformed content', async (t) => {
  const dir = await makeTmpDir(t);
  await writeFile(join(dir, 'token'), 'short\n', { mode: 0o600 });
  await assert.rejects(loadOrCreateToken(dir), /--rotate-token/);
});

test('loadOrCreateToken rejects a non-regular token file', async (t) => {
  const dir = await makeTmpDir(t);
  await mkdir(join(dir, 'token'));
  await assert.rejects(loadOrCreateToken(dir), /regular file/);
});

test('loadToken fails before the first start', async (t) => {
  await assert.rejects(loadToken(await makeTmpDir(t)), /start pitwall/);
});

test('the token file holds the token followed by a newline', async (t) => {
  const dir = await makeTmpDir(t);
  const token = await loadOrCreateToken(dir);
  assert.equal(await readFile(join(dir, 'token'), 'utf8'), `${token}\n`);
});

test('persist leaves no temporary file when the token file cannot be replaced', async (t) => {
  const dir = await makeTmpDir(t);
  await mkdir(join(dir, 'token'));
  const { persist } = await resolveToken(dir, { rotate: true });
  await assert.rejects(persist(), { code: /^E/ });
  assert.deepEqual(await readdir(dir), ['token']);
});

test('resolveToken writes nothing until persist is called', async (t) => {
  const dir = await makeTmpDir(t);
  const existing = await loadOrCreateToken(dir);
  const { token, persist } = await resolveToken(dir, { rotate: true });
  assert.notEqual(token, existing);
  assert.equal(await loadToken(dir), existing);
  await persist();
  assert.equal(await loadToken(dir), token);
});
