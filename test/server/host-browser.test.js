import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { createHostOpener, hostBrowserCommand } from '../../src/server/host-browser.js';

const URL_TO_OPEN = 'https://auth.example.com/authorize?state=s';
const SETTLE_MS = 50;

test('the opener is BROWSER when it names a lone program, else the platform one', () => {
  /** @type {Record<string, [Record<string, string>, string, string]>} */
  const cases = {
    'BROWSER set': [{ BROWSER: 'xdg-open' }, 'linux', 'xdg-open'],
    'BROWSER as a path': [{ BROWSER: '/opt/bin/helper' }, 'linux', '/opt/bin/helper'],
    'BROWSER with arguments': [{ BROWSER: 'firefox --new-tab' }, 'linux', 'xdg-open'],
    'BROWSER as a list': [{ BROWSER: 'firefox:chromium' }, 'linux', 'xdg-open'],
    'BROWSER with a placeholder': [{ BROWSER: 'firefox%s' }, 'linux', 'xdg-open'],
    'BROWSER empty': [{ BROWSER: '' }, 'linux', 'xdg-open'],
    'no BROWSER on Linux': [{}, 'linux', 'xdg-open'],
    'no BROWSER on macOS': [{}, 'darwin', 'open'],
  };
  for (const [name, [env, platform, want]] of Object.entries(cases)) {
    assert.equal(hostBrowserCommand(env, platform), want, name);
  }
});

/** @typedef {EventEmitter & {unref: () => void, unrefs: number}} FakeChild */

/**
 * @param {(child: FakeChild) => void} behave
 */
function fakeSpawn(behave) {
  /** @type {{command: string, args: string[], options: any}[]} */
  const calls = [];
  /** @type {FakeChild[]} */
  const children = [];
  const spawnProcess = /** @type {any} */ (
    (/** @type {string} */ command, /** @type {string[]} */ args, /** @type {any} */ options) => {
      calls.push({ command, args, options });
      const child = Object.assign(new EventEmitter(), {
        unrefs: 0,
        unref() {
          child.unrefs += 1;
        },
      });
      children.push(child);
      queueMicrotask(() => behave(child));
      return child;
    }
  );
  return { spawnProcess, calls, children };
}

test('the opener reports whether it took the page', async () => {
  /** @type {Record<string, {behave: (child: FakeChild) => void, want: boolean}>} */
  const cases = {
    'it exits with 0': { behave: (child) => child.emit('exit', 0), want: true },
    'it exits with an error': { behave: (child) => child.emit('exit', 3), want: false },
    'it is killed': { behave: (child) => child.emit('exit', null), want: false },
    'it cannot start': { behave: (child) => child.emit('error', new Error('ENOENT')), want: false },
    'it still runs after the settle time': { behave: () => {}, want: true },
  };
  for (const [name, { behave, want }] of Object.entries(cases)) {
    const { spawnProcess, calls } = fakeSpawn(behave);
    const open = createHostOpener({
      command: 'opener',
      env: { BROWSER: 'opener' },
      spawnProcess,
      settleMs: SETTLE_MS,
    });
    assert.equal(await open(URL_TO_OPEN), want, name);
    assert.deepEqual(
      calls.map(({ command, args }) => [command, args]),
      [['opener', [URL_TO_OPEN]]],
      name,
    );
  }
});

test('the opener runs without a shell, detached and silent, and is never killed', async () => {
  const { spawnProcess, calls, children } = fakeSpawn(() => {});
  const env = { BROWSER: 'opener', HOME: '/home/dev' };
  const open = createHostOpener({ command: 'opener', env, spawnProcess, settleMs: SETTLE_MS });
  assert.equal(await open(URL_TO_OPEN), true);
  assert.deepEqual(calls[0].options, { env, stdio: 'ignore', detached: true });
  assert.equal(children[0].unrefs, 1);
  assert.equal(children[0].listenerCount('exit'), 1);
});

test('an opener that throws while spawning reports false', async () => {
  const open = createHostOpener({
    command: 'opener',
    env: {},
    spawnProcess: /** @type {any} */ (
      () => {
        throw new Error('EACCES');
      }
    ),
    settleMs: SETTLE_MS,
  });
  assert.equal(await open(URL_TO_OPEN), false);
});
