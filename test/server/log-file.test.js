import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  LOG_FILE_NAME,
  LOG_FILE_RETRY_MAX_MS,
  LOG_FILE_RETRY_MS,
} from '../../src/server/constants.js';
import { logFilePath, openLogFile } from '../../src/server/log-file.js';
import { makeTmpDir } from '../helpers/tmp.js';

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const dir = await makeTmpDir(t);
  /** @type {unknown[]} */
  const errors = [];
  const path = join(dir, LOG_FILE_NAME);
  /** @param {{maxBytes?: number, keep?: number, now?: () => number}} [options] */
  const open = (options = {}) => {
    const file = openLogFile(path, { onError: (err) => errors.push(err), ...options });
    t.after(() => file.close());
    return file;
  };
  return { dir, path, errors, open };
}

test('the log path sits in the state directory', () => {
  assert.equal(logFilePath('/state'), '/state/pitwall.log');
});

test('lines are appended to a private file, across reopens', async (t) => {
  const { path, errors, open } = await setup(t);
  const first = open();
  first.write('one\n');
  first.close();
  open().write('two\n');
  assert.equal(await readFile(path, 'utf8'), 'one\ntwo\n');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(errors, []);
});

test('an existing file with loose permissions is tightened', async (t) => {
  const { path, errors, open } = await setup(t);
  await writeFile(path, 'old\n', { mode: 0o644 });
  open().write('new\n');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal(await readFile(path, 'utf8'), 'old\nnew\n');
  assert.deepEqual(errors, []);
});

test('the file rotates by size and keeps a bounded number of older files', async (t) => {
  const { dir, path, errors, open } = await setup(t);
  const file = open({ maxBytes: 100, keep: 2 });
  for (let i = 0; i < 10; i += 1) {
    file.write(`${String(i).repeat(29)}\n`);
  }
  assert.deepEqual((await readdir(dir)).sort(), [
    LOG_FILE_NAME,
    `${LOG_FILE_NAME}.1`,
    `${LOG_FILE_NAME}.2`,
  ]);
  const read = async (/** @type {string} */ name) =>
    (await readFile(name, 'utf8')).split('\n').filter(Boolean);
  assert.deepEqual(
    (await read(path)).map((line) => line[0]),
    ['9'],
  );
  assert.deepEqual(
    (await read(`${path}.1`)).map((line) => line[0]),
    ['6', '7', '8'],
  );
  assert.deepEqual(
    (await read(`${path}.2`)).map((line) => line[0]),
    ['3', '4', '5'],
  );
  for (const name of [path, `${path}.1`, `${path}.2`]) {
    const { size, mode } = await stat(name);
    assert.equal(size <= 100, true, name);
    assert.equal(mode & 0o777, 0o600, name);
  }
  assert.deepEqual(errors, []);
});

test('a single line longer than the limit is still written whole', async (t) => {
  const { path, open } = await setup(t);
  const file = open({ maxBytes: 10, keep: 1 });
  file.write(`${'x'.repeat(50)}\n`);
  file.write('next\n');
  assert.equal(await readFile(path, 'utf8'), 'next\n');
  assert.equal((await readFile(`${path}.1`, 'utf8')).length, 51);
});

test('sizes count bytes, not characters', async (t) => {
  const { path, open } = await setup(t);
  const file = open({ maxBytes: 20, keep: 1 });
  file.write('éééééééé\n');
  file.write('éééééééé\n');
  assert.equal((await readFile(`${path}.1`, 'utf8')).length, 9);
});

test('a symlink or a directory in place of the file is refused and nothing is written', async (t) => {
  const { dir, path, errors, open } = await setup(t);
  const target = join(dir, 'target');
  await writeFile(target, 'keep');
  await symlink(target, path);
  const linked = open();
  linked.write('never\n');
  assert.equal(await readFile(target, 'utf8'), 'keep');
  assert.equal(errors.length, 1);

  const other = await makeTmpDir(t);
  await mkdir(join(other, LOG_FILE_NAME));
  const second = openLogFile(join(other, LOG_FILE_NAME), { onError: (err) => errors.push(err) });
  second.write('never\n');
  assert.equal(errors.length, 2);
});

test('a failing rotation drops the sink once and never throws', async (t) => {
  const { path, errors, open } = await setup(t);
  await mkdir(`${path}.1`);
  await writeFile(join(`${path}.1`, 'blocker'), '');
  const file = open({ maxBytes: 10, keep: 1 });
  file.write('0123456789\n');
  assert.doesNotThrow(() => file.write('more\n'));
  assert.doesNotThrow(() => file.write('and more\n'));
  assert.equal(errors.length, 1);
  assert.equal(await readFile(path, 'utf8'), '0123456789\n');
});

test('writing after close is ignored', async (t) => {
  const { path, errors, open } = await setup(t);
  const file = open();
  file.write('a\n');
  file.close();
  file.write('b\n');
  file.close();
  assert.equal(await readFile(path, 'utf8'), 'a\n');
  assert.deepEqual(errors, []);
});

test('a sink that failed to open tries again after a delay and then writes', async (t) => {
  const { dir, path, errors, open } = await setup(t);
  const target = join(dir, 'target');
  await writeFile(target, 'keep');
  await symlink(target, path);
  const clock = { now: 5_000 };
  const file = open({ now: () => clock.now });
  assert.equal(errors.length, 1);
  await rm(path);

  clock.now += LOG_FILE_RETRY_MS - 1;
  file.write('too early\n');
  assert.equal(existsSync(path), false);
  assert.equal(errors.length, 1);

  clock.now += 1;
  file.write('back\n');
  file.write('again\n');
  assert.equal(await readFile(path, 'utf8'), 'back\nagain\n');
  assert.equal(await readFile(target, 'utf8'), 'keep');
  assert.equal(errors.length, 1);
});

test('the delay between attempts doubles up to a ceiling and each failure is reported', async (t) => {
  const { dir, path, errors, open } = await setup(t);
  await writeFile(join(dir, 'target'), '');
  await symlink(join(dir, 'target'), path);
  const clock = { now: 0 };
  const file = open({ now: () => clock.now });
  assert.equal(errors.length, 1);

  /** @param {number} elapsed @param {number} reported */
  const writeAfter = (elapsed, reported, message = 'x') => {
    clock.now += elapsed;
    file.write('x\n');
    assert.equal(errors.length, reported, message);
  };
  writeAfter(LOG_FILE_RETRY_MS - 1, 1, 'before the first retry');
  writeAfter(1, 2, 'first retry');
  writeAfter(2 * LOG_FILE_RETRY_MS - 1, 2, 'before the second retry');
  writeAfter(1, 3, 'second retry');
  writeAfter(4 * LOG_FILE_RETRY_MS - 1, 3, 'before the third retry');
  writeAfter(1, 4, 'third retry');

  let reported = 4;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    reported += 1;
    writeAfter(LOG_FILE_RETRY_MAX_MS, reported, `attempt ${attempt} at the ceiling`);
  }
  writeAfter(LOG_FILE_RETRY_MAX_MS - 1, reported, 'just before the ceiling');
  writeAfter(1, reported + 1, 'at the ceiling');
});

test('a sink that failed to rotate recovers once the cause is gone', async (t) => {
  const { path, errors, open } = await setup(t);
  await mkdir(`${path}.1`);
  await writeFile(join(`${path}.1`, 'blocker'), '');
  const clock = { now: 0 };
  const file = open({ maxBytes: 10, keep: 1, now: () => clock.now });
  file.write('0123456789\n');
  file.write('lost\n');
  assert.equal(errors.length, 1);

  await rm(`${path}.1`, { recursive: true });
  clock.now += LOG_FILE_RETRY_MS;
  file.write('more\n');
  assert.equal(errors.length, 1);
  assert.equal(await readFile(path, 'utf8'), 'more\n');
  assert.equal(await readFile(`${path}.1`, 'utf8'), '0123456789\n');
});

test('close ends the retries for good', async (t) => {
  const { dir, path, errors, open } = await setup(t);
  await writeFile(join(dir, 'target'), '');
  await symlink(join(dir, 'target'), path);
  const clock = { now: 0 };
  const file = open({ now: () => clock.now });
  await rm(path);
  file.close();
  clock.now += LOG_FILE_RETRY_MAX_MS;
  file.write('late\n');
  assert.equal(existsSync(path), false);
  assert.equal(errors.length, 1);
});
