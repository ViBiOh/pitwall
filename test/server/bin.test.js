import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const BIN = new URL('../../bin/pitwall.js', import.meta.url);
const PACKAGE = new URL('../../package.json', import.meta.url);

test('the Node guard of the entry point is the major version of engines.node', async () => {
  const source = await readFile(BIN, 'utf8');
  const { engines } = JSON.parse(await readFile(PACKAGE, 'utf8'));
  const guard = /const MIN_NODE_MAJOR = (\d+);/.exec(source);
  assert.equal(guard?.[1], /^>=(\d+)$/.exec(engines.node)?.[1]);
});

test('the entry point loads nothing before the guard has run', async () => {
  const source = await readFile(BIN, 'utf8');
  const guardAt = source.indexOf('MIN_NODE_MAJOR) {');
  assert.notEqual(guardAt, -1);
  assert.doesNotMatch(source, /^import /m);
  assert.ok(source.indexOf("import('../src/server/main.js')") > guardAt);
});

test('the entry point answers --version and a usage error without starting a server', async () => {
  const version = await run(process.execPath, [BIN.pathname, '--version']);
  assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/);
  await assert.rejects(run(process.execPath, [BIN.pathname, '--no-such-flag']), (err) => {
    assert.equal(/** @type {{code: number}} */ (err).code, 2);
    return true;
  });
});
