import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { PID_FILE_NAME } from '../../src/server/constants.js';
import {
  pidFilePath,
  readServerPid,
  readStartTime,
  removePidFile,
  writePidFile,
} from '../../src/server/pid-file.js';
import { makeTmpDir } from '../helpers/tmp.js';

const BIN = '/srv/pitwall/bin/pitwall.js';
const STARTED = 'boot-1/123456';

/**
 * @param {number} pid
 * @param {Partial<{start: string | null, bin: string, instance: string | null}>} [fields]
 */
const record = (pid, fields = {}) =>
  JSON.stringify({ pid, start: STARTED, bin: BIN, instance: null, ...fields });

test('writePidFile leaves a private record of the server and no temporary file', async (t) => {
  const dir = await makeTmpDir(t);
  await writePidFile(dir, {
    bin: BIN,
    instance: 'work',
    pid: 4242,
    startTime: async () => STARTED,
  });
  assert.equal(pidFilePath(dir), join(dir, PID_FILE_NAME));
  assert.deepEqual(JSON.parse(await readFile(pidFilePath(dir), 'utf8')), {
    pid: 4242,
    start: STARTED,
    bin: BIN,
    instance: 'work',
  });
  assert.equal((await stat(pidFilePath(dir))).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dir), [PID_FILE_NAME]);
  await writePidFile(dir, { bin: BIN, instance: null, pid: 4243, startTime: async () => null });
  assert.deepEqual(JSON.parse(await readFile(pidFilePath(dir), 'utf8')), {
    pid: 4243,
    start: null,
    bin: BIN,
    instance: null,
  });
  assert.deepEqual(await readdir(dir), [PID_FILE_NAME]);
});

test('writePidFile leaves no temporary file when the pid file cannot be replaced', async (t) => {
  const dir = await makeTmpDir(t);
  await mkdir(pidFilePath(dir));
  await assert.rejects(writePidFile(dir, { bin: BIN, instance: null }), { code: /^E/ });
  assert.deepEqual(await readdir(dir), [PID_FILE_NAME]);
});

test('writePidFile records the running process by default', async (t) => {
  const dir = await makeTmpDir(t);
  await writePidFile(dir, { bin: BIN, instance: null });
  const written = JSON.parse(await readFile(pidFilePath(dir), 'utf8'));
  assert.equal(written.pid, process.pid);
  assert.equal(written.start, await readStartTime(process.pid));
  assert.deepEqual(await readServerPid(dir, { bin: BIN, instance: null }), {
    state: 'running',
    pid: process.pid,
  });
});

test('removePidFile only removes a file that still names the pid', async (t) => {
  const cases = {
    'its own pid': { content: record(4242), removed: true },
    'a newer server': { content: record(4243), removed: false },
    garbage: { content: 'x', removed: false },
    'the old plain pid format': { content: '4242\n', removed: false },
    'no file': { content: null, removed: true },
  };
  for (const [name, { content, removed }] of Object.entries(cases)) {
    const dir = await makeTmpDir(t);
    if (content !== null) {
      await writeFile(pidFilePath(dir), content);
    }
    await removePidFile(dir, 4242);
    const left = await readdir(dir);
    assert.deepEqual(left, removed ? [] : [PID_FILE_NAME], name);
  }
});

test('readServerPid trusts a pid only while the process started when the server wrote it, from this entry point and instance', async (t) => {
  /**
   * `now` is what the operating system says about the process that has the pid today, never its
   * command line: a lookalike that reused the pid is told apart by its start time.
   * @type {Record<string, {content: string | null, now: string | null, instance?: string | null, expected: import('../../src/server/pid-file.js').ServerPid}>}
   */
  const cases = {
    'no file': { content: null, now: null, expected: { state: 'none' } },
    'the server': {
      content: record(4242),
      now: STARTED,
      expected: { state: 'running', pid: 4242 },
    },
    'the server of an instance': {
      content: record(4242, { instance: 'work' }),
      now: STARTED,
      instance: 'work',
      expected: { state: 'running', pid: 4242 },
    },
    'surrounding whitespace': {
      content: `\n  ${record(4242)}  \n\n`,
      now: STARTED,
      expected: { state: 'running', pid: 4242 },
    },
    'a process that is gone': {
      content: record(4242),
      now: null,
      expected: { state: 'stale', pid: 4242 },
    },
    'vim that reused the pid': {
      content: record(4242),
      now: 'boot-1/999999',
      expected: { state: 'stale', pid: 4242 },
    },
    'git -C that reused the pid': {
      content: record(4242),
      now: 'boot-1/999998',
      expected: { state: 'stale', pid: 4242 },
    },
    'rg that reused the pid': {
      content: record(4242),
      now: 'boot-1/999997',
      expected: { state: 'stale', pid: 4242 },
    },
    'tmux attach that reused the pid': {
      content: record(4242),
      now: 'boot-1/999996',
      expected: { state: 'stale', pid: 4242 },
    },
    'the same tick after another boot': {
      content: record(4242),
      now: 'boot-2/123456',
      expected: { state: 'stale', pid: 4242 },
    },
    'the server of another instance': {
      content: record(4242, { instance: 'other' }),
      now: STARTED,
      instance: 'work',
      expected: { state: 'stale', pid: 4242 },
    },
    'the main server read as an instance': {
      content: record(4242),
      now: STARTED,
      instance: 'work',
      expected: { state: 'stale', pid: 4242 },
    },
    'an instance read as the main server': {
      content: record(4242, { instance: 'work' }),
      now: STARTED,
      expected: { state: 'stale', pid: 4242 },
    },
    'the server of another checkout': {
      content: record(4242, { bin: '/home/other/pitwall/bin/pitwall.js' }),
      now: STARTED,
      expected: { state: 'stale', pid: 4242 },
    },
    'a record without a start time': {
      content: record(4242, { start: null }),
      now: null,
      expected: { state: 'stale', pid: 4242 },
    },
    'a record without a start time whose process has one': {
      content: record(4242, { start: null }),
      now: STARTED,
      expected: { state: 'stale', pid: 4242 },
    },
    'the old plain pid format': {
      content: '4242\n',
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
    text: { content: 'abc', now: STARTED, expected: { state: 'stale', pid: null } },
    'an empty file': { content: '', now: STARTED, expected: { state: 'stale', pid: null } },
    'a record that is not an object': {
      content: '[4242]',
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
    'a zero pid': {
      content: record(0),
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
    'a negative pid': {
      content: record(-1),
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
    'a fractional pid': {
      content: record(42.5),
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
    'a pid that is a string': {
      content: JSON.stringify({ pid: '4242', start: STARTED, bin: BIN, instance: null }),
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
    'a missing bin': {
      content: JSON.stringify({ pid: 4242, start: STARTED, instance: null }),
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
    'a missing instance': {
      content: JSON.stringify({ pid: 4242, start: STARTED, bin: BIN }),
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
    'a start time that is a number': {
      content: JSON.stringify({ pid: 4242, start: 5, bin: BIN, instance: null }),
      now: STARTED,
      expected: { state: 'stale', pid: null },
    },
  };
  for (const [name, { content, now, instance = null, expected }] of Object.entries(cases)) {
    const dir = await makeTmpDir(t);
    if (content !== null) {
      await writeFile(pidFilePath(dir), content);
    }
    /** @type {number[]} */
    const asked = [];
    const result = await readServerPid(dir, {
      bin: BIN,
      instance,
      startTime: async (pid) => {
        asked.push(pid);
        return now;
      },
    });
    assert.deepEqual(result, expected, name);
    assert.ok(asked.length <= 1, name);
    if (asked.length === 1) {
      assert.equal(asked[0], 4242, name);
    }
  }
});

test('readServerPid asks for the start time only when the record could match', async (t) => {
  const cases = {
    'another entry point': record(4242, { bin: '/elsewhere/pitwall.js' }),
    'another instance': record(4242, { instance: 'other' }),
    'no start time recorded': record(4242, { start: null }),
    'a malformed record': 'not json',
  };
  for (const [name, content] of Object.entries(cases)) {
    const dir = await makeTmpDir(t);
    await writeFile(pidFilePath(dir), content);
    const result = await readServerPid(dir, {
      bin: BIN,
      instance: null,
      startTime: async () => assert.fail(`${name}: no process is looked at`),
    });
    assert.equal(result.state, 'stale', name);
  }
});

test('readStartTime is a stable token for a running process and null for one that is gone', async () => {
  const first = await readStartTime(process.pid);
  assert.equal(typeof first, 'string');
  assert.notEqual(first, '');
  assert.equal(await readStartTime(process.pid), first);

  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 100000)']);
  const childPid = /** @type {number} */ (child.pid);
  const childStart = await readStartTime(childPid);
  assert.equal(typeof childStart, 'string');
  assert.notEqual(childStart, first);
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal(await readStartTime(childPid), null);
});
