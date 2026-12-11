import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SHELL, SHELL_OUTPUT_MAX_BYTES } from '../../src/server/constants.js';
import { cleanOutput, createShellRunner, pickShell } from '../../src/server/shell.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { waitFor } from '../helpers/wait.js';

const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);
const SH_ENV = { SHELL: '/bin/sh', PATH: process.env.PATH };

/**
 * @param {import('node:test').TestContext} t
 * @param {Partial<Parameters<typeof createShellRunner>[0]>} [options]
 */
async function runner(t, options = {}) {
  const cwd = await makeTmpDir(t);
  return { cwd, shell: createShellRunner({ env: SH_ENV, cwd, ...options }) };
}

/** @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('pickShell takes a known shell given by an absolute path, else /bin/sh', () => {
  const cases = {
    bash: { SHELL: '/bin/bash', expected: '/bin/bash' },
    'zsh elsewhere': { SHELL: '/opt/homebrew/bin/zsh', expected: '/opt/homebrew/bin/zsh' },
    dash: { SHELL: '/usr/bin/dash', expected: '/usr/bin/dash' },
    ksh: { SHELL: '/bin/ksh', expected: '/bin/ksh' },
    'a relative path': { SHELL: 'bash', expected: DEFAULT_SHELL },
    'an unknown shell': { SHELL: '/usr/bin/fish', expected: DEFAULT_SHELL },
    'a program that is no shell': { SHELL: '/usr/bin/python3', expected: DEFAULT_SHELL },
    unset: { SHELL: undefined, expected: DEFAULT_SHELL },
    empty: { SHELL: '', expected: DEFAULT_SHELL },
  };
  for (const [name, { SHELL, expected }] of Object.entries(cases)) {
    assert.equal(pickShell({ SHELL }), expected, name);
  }
});

test('cleanOutput drops escape sequences and control characters but newlines and tabs', () => {
  const cases = {
    colors: { input: `${ESC}[31mred${ESC}[0m text`, expected: 'red text' },
    'a window title': { input: `${ESC}]0;title${BEL}after`, expected: 'after' },
    'a title ended by ST': { input: `${ESC}]0;title${ESC}\\after`, expected: 'after' },
    'a charset switch': { input: `${ESC}(Bplain`, expected: 'plain' },
    'CRLF line ends': { input: 'a\r\nb\r\n', expected: 'a\nb\n' },
    'a progress bar': { input: '10%\r50%\r100%\ndone', expected: '100%\ndone' },
    'a line ended by a carriage return': { input: 'done\r', expected: 'done' },
    'CR CR LF line ends': { input: 'a\r\r\nb', expected: 'a\nb' },
    'tabs and newlines stay': { input: 'a\tb\nc', expected: 'a\tb\nc' },
    'bell and backspace go': { input: `a${BEL}b\bc`, expected: 'abc' },
    'bidi overrides go': { input: 'safe\u202Eevil', expected: 'safeevil' },
    'unicode stays': { input: 'héllo wörld ✓', expected: 'héllo wörld ✓' },
  };
  for (const [name, { input, expected }] of Object.entries(cases)) {
    assert.equal(cleanOutput(input), expected, name);
  }
});

test('commands report their output, exit code and signal', async (t) => {
  const cases = {
    'stdout and exit 0': {
      command: 'printf "hello\\n"',
      expected: { stdout: 'hello\n', stderr: '', exitCode: 0, signal: null },
    },
    'stderr and a failure': {
      command: 'echo oops >&2; exit 3',
      expected: { stdout: '', stderr: 'oops\n', exitCode: 3, signal: null },
    },
    'both streams': {
      command: 'echo out; echo err >&2',
      expected: { stdout: 'out\n', stderr: 'err\n', exitCode: 0, signal: null },
    },
    'a signal': {
      command: 'kill -TERM $$',
      expected: { stdout: '', stderr: '', exitCode: null, signal: 'SIGTERM' },
    },
    'stdin is empty': {
      command: 'cat; echo end',
      expected: { stdout: 'end\n', stderr: '', exitCode: 0, signal: null },
    },
  };
  const { shell } = await runner(t);
  for (const [name, { command, expected }] of Object.entries(cases)) {
    const result = await shell.run(command).promise;
    assert.deepEqual(
      {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        signal: result.signal,
      },
      expected,
      name,
    );
    assert.equal(result.timedOut, false, name);
    assert.equal(result.cancelled, false, name);
    assert.equal(result.truncated, false, name);
    assert.ok(result.durationMs >= 0, name);
  }
});

test('a command starts in the session directory without the SDK only variables', async (t) => {
  const cwd = await makeTmpDir(t);
  const shell = createShellRunner({
    env: {
      ...SH_ENV,
      KEEP: 'kept',
      CLAUDE_AGENT_SDK_CLIENT_APP: 'pitwall/1',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    },
    cwd,
  });
  const result = await shell.run(
    'pwd; echo "$KEEP"; echo "${CLAUDE_AGENT_SDK_CLIENT_APP-unset}"; echo "${CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS-unset}"',
  ).promise;
  assert.equal(result.stdout, `${cwd}\nkept\nunset\nunset\n`);
});

test('the output is scrubbed', async (t) => {
  const { shell } = await runner(t, { scrub: (text) => text.replaceAll('s3cret', '[redacted]') });
  const result = await shell.run('echo token=s3cret; echo s3cret >&2').promise;
  assert.equal(result.stdout, 'token=[redacted]\n');
  assert.equal(result.stderr, '[redacted]\n');
});

test('long output keeps its head and tail, and the pipe is read to the end', async (t) => {
  const max = 1_000;
  const { shell } = await runner(t, { maxBytes: max });
  const result = await shell.run(
    'i=0; while [ $i -lt 4000 ]; do echo "line $i"; i=$((i+1)); done; echo done >&2',
  ).promise;
  assert.equal(result.exitCode, 0);
  assert.equal(result.truncated, true);
  assert.ok(result.stdout.startsWith('line 0\nline 1\n'));
  assert.ok(result.stdout.endsWith('line 3999\n'));
  assert.match(result.stdout, /\n… \[\d+ bytes omitted\]\n/);
  assert.ok(result.stdout.length < max + 100);
  assert.equal(result.stderr, 'done\n');
  assert.ok(SHELL_OUTPUT_MAX_BYTES < 131_072);
});

test('a cut of long output splits no character and no escape sequence', async (t) => {
  const { cwd, shell } = await runner(t, { maxBytes: 1_001 });
  const cases = {
    // An odd start puts the cut of the head inside a two byte character
    'one long line of accents': `x${'é'.repeat(2_000)}`,
    'colored lines': Array.from(
      { length: 400 },
      (_item, i) => `${ESC}[32mline ${i}${ESC}[0m\n`,
    ).join(''),
  };
  for (const [name, content] of Object.entries(cases)) {
    await writeFile(join(cwd, 'out.txt'), content);
    const result = await shell.run('cat out.txt').promise;
    assert.equal(result.truncated, true, name);
    assert.ok(!result.stdout.includes('\uFFFD'), name);
    const kept = result.stdout.split('\n').filter((line) => line !== '' && !line.startsWith('…'));
    for (const line of kept) {
      assert.match(line, /^(?:x?é+|line \d+)$/, name);
    }
  }
});

test('output with NUL bytes is reported as binary', async (t) => {
  const { cwd, shell } = await runner(t);
  await writeFile(join(cwd, 'blob.bin'), Buffer.from([1, 2, 0, 3, 4]));
  const result = await shell.run('cat blob.bin').promise;
  assert.equal(result.stdout, '[binary output, 5 bytes]');
  assert.equal(result.exitCode, 0);
});

test('a timeout stops the whole process group', async (t) => {
  const { shell } = await runner(t, { timeoutMs: 100, killGraceMs: 100 });
  const result = await shell.run('sleep 30 & echo $!; wait').promise;
  assert.equal(result.timedOut, true);
  assert.equal(result.cancelled, false);
  assert.equal(result.exitCode, null);
  const child = Number(result.stdout.trim());
  assert.ok(child > 0);
  await waitFor(() => !alive(child), 'the background sleep to be gone');
});

test('a command that ignores SIGTERM is killed after the grace period', async (t) => {
  const { shell } = await runner(t, { timeoutMs: 50, killGraceMs: 100 });
  const result = await shell.run('trap "" TERM; echo ready; while :; do sleep 0.05; done').promise;
  assert.equal(result.timedOut, true);
  assert.equal(result.signal, 'SIGKILL');
  assert.equal(result.stdout, 'ready\n');
});

test('kill cancels a running command and keeps what it printed', async (t) => {
  const { cwd, shell } = await runner(t);
  const run = shell.run('echo started; touch marker; sleep 30');
  await waitFor(() => existsSync(join(cwd, 'marker')), 'the command to start');
  run.kill();
  const result = await run.promise;
  assert.equal(result.cancelled, true);
  assert.equal(result.timedOut, false);
  assert.equal(result.stdout, 'started\n');
  run.kill();
});

test('a background job that keeps the pipes open does not hold the result', async (t) => {
  const { shell } = await runner(t, { drainMs: 50 });
  const started = Date.now();
  const result = await shell.run('sleep 30 & echo $!').promise;
  const job = Number(result.stdout.trim());
  t.after(() => {
    try {
      process.kill(job, 'SIGKILL');
    } catch {
      // gone already
    }
  });
  assert.equal(result.exitCode, 0);
  assert.ok(Date.now() - started < 10_000);
  // A normal exit leaves the job alone
  assert.equal(alive(job), true);
});

test('close stops a job that a command left running in the background', async (t) => {
  const { shell } = await runner(t, { drainMs: 50, killGraceMs: 100 });
  const result = await shell.run('sleep 30 & echo $!').promise;
  const job = Number(result.stdout.trim());
  t.after(() => {
    try {
      process.kill(job, 'SIGKILL');
    } catch {
      // gone already
    }
  });
  assert.equal(alive(job), true);
  shell.close();
  await waitFor(() => !alive(job), 'the background job to be gone');
});

test('a group whose jobs all ended is forgotten, so close signals nothing', async (t) => {
  /** @type {[number, NodeJS.Signals | 0][]} */
  const signals = [];
  const { shell } = await runner(t, {
    drainMs: 50,
    probeMs: 20,
    killProcess: (pid, signal) => {
      signals.push([pid, signal]);
      process.kill(pid, signal);
    },
  });
  const result = await shell.run('sleep 0.2 & echo $!').promise;
  const job = Number(result.stdout.trim());
  await waitFor(() => !alive(job), 'the background job to end');
  const probed = signals.length;
  await waitFor(() => signals.length > probed, 'a probe after the job ended');
  shell.close();
  assert.deepEqual(
    signals.filter(([, signal]) => signal !== 0),
    [],
  );
});

test('a shell or directory that does not exist gives a result, never a throw', async (t) => {
  const cwd = await makeTmpDir(t);
  const cases = {
    'a missing shell': { env: { SHELL: '/nonexistent/bash' }, dir: cwd },
    'a missing directory': { env: SH_ENV, dir: join(cwd, 'gone') },
  };
  for (const [name, { env, dir }] of Object.entries(cases)) {
    const result = await createShellRunner({ env, cwd: dir }).run('echo hi').promise;
    assert.equal(result.exitCode, null, name);
    assert.equal(result.stdout, '', name);
    assert.match(result.stderr, /^Could not run the command with .+: ENOENT$/, name);
  }
});

test('a command the shell cannot take is refused as a result', async (t) => {
  const { shell } = await runner(t);
  const result = await shell.run('echo a\0b').promise;
  assert.equal(result.exitCode, null);
  assert.match(result.stderr, /^Could not run the command/);
});

test('a bad SHELL falls back to /bin/sh', async (t) => {
  const cwd = await makeTmpDir(t);
  const shell = createShellRunner({ env: { SHELL: 'fish', PATH: process.env.PATH }, cwd });
  const result = await shell.run('echo works').promise;
  assert.equal(result.stdout, 'works\n');
});
