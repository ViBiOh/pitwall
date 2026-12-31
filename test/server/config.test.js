import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  ENV_NAME_RE,
  INSTANCE_NAME_RE,
  MAX_ENV_DENY,
  NAME_MAX_CHARS,
} from '../../src/server/constants.js';
import { parseCli } from '../../src/server/config.js';
import { statePaths } from '../../src/server/state-paths.js';
import { makeTmpDir } from '../helpers/tmp.js';

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const home = await makeTmpDir(t);
  const env = { HOME: home };
  return {
    home,
    env,
    /** @param {string[]} args */
    configOf(args, extraEnv = env) {
      const parsed = parseCli(args, extraEnv);
      assert.ok(
        parsed.command === 'run' ||
          parsed.command === 'url' ||
          parsed.command === 'logfile' ||
          parsed.command === 'status',
      );
      return parsed.config;
    },
    /** @param {string[]} args */
    commandOf: (args) => parseCli(args, env).command,
  };
}

test('defaults', async (t) => {
  const { home, env, configOf } = await setup(t);
  assert.equal(parseCli([], env).command, 'run');
  assert.deepEqual(configOf([]), {
    root: home,
    cwd: home,
    projects: [],
    host: configOf([]).host,
    name: configOf([]).host,
    home,
    instance: null,
    stateRoot: join(home, '.local/state/pitwall'),
    stateDir: join(home, '.local/state/pitwall'),
    configDir: join(home, '.config/pitwall'),
    socketPath: statePaths(join(home, '.local/state/pitwall')).socket,
    port: null,
    urlPort: 33044,
    permissionMode: null,
    permissionModes: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'],
    allowBypass: false,
    effort: null,
    defaultHarness: null,
    rotateToken: false,
    hostBrowser: true,
    remote: null,
    restore: true,
    envDeny: [],
    claudePath: null,
    piPath: null,
    debug: false,
  });
});

test('the state directory honors an absolute XDG_STATE_HOME only', async (t) => {
  const { home, configOf } = await setup(t);
  const stateDirOf = (/** @type {Record<string, string>} */ env) =>
    configOf([], { HOME: home, ...env }).stateDir;
  assert.equal(stateDirOf({ XDG_STATE_HOME: '/x/state' }), '/x/state/pitwall');
  assert.equal(stateDirOf({ XDG_STATE_HOME: 'relative' }), join(home, '.local/state/pitwall'));
  assert.equal(stateDirOf({ XDG_STATE_HOME: '' }), join(home, '.local/state/pitwall'));
});

test('the config directory honors an absolute XDG_CONFIG_HOME only', async (t) => {
  const { home, configOf } = await setup(t);
  const configDirOf = (/** @type {Record<string, string>} */ env) =>
    configOf([], { HOME: home, ...env }).configDir;
  assert.equal(configDirOf({ XDG_CONFIG_HOME: '/x/config' }), '/x/config/pitwall');
  assert.equal(configDirOf({ XDG_CONFIG_HOME: 'relative' }), join(home, '.config/pitwall'));
  assert.equal(configDirOf({}), join(home, '.config/pitwall'));
});

test('an instance has a state directory, socket, token and log of its own', async (t) => {
  const { home, configOf } = await setup(t);
  const main = configOf([]);
  const second = configOf(['--instance', 'second']);
  const third = configOf(['--instance', 'third_2-x']);
  const stateRoot = join(home, '.local/state/pitwall');
  assert.equal(main.instance, null);
  assert.equal(second.instance, 'second');
  assert.equal(second.stateRoot, stateRoot);
  assert.equal(second.stateDir, join(stateRoot, 'instances', 'second'));
  assert.equal(second.socketPath, statePaths(join(stateRoot, 'instances', 'second')).socket);
  assert.equal(third.stateDir, join(stateRoot, 'instances', 'third_2-x'));
  assert.notEqual(second.stateDir, third.stateDir);
  assert.equal(main.stateDir, stateRoot);
});

test('an explicit --socket still wins for an instance', async (t) => {
  const { configOf } = await setup(t);
  assert.equal(
    configOf(['--instance', 'second', '--socket', '/run/x.sock']).socketPath,
    '/run/x.sock',
  );
});

test('instance names are short and made of letters, digits, dashes and underscores', async (t) => {
  const { commandOf } = await setup(t);
  const cases = {
    empty: '',
    'with a slash': 'a/b',
    'path escape': '..',
    'with a dot': 'a.b',
    'with a space': 'a b',
    'too long': 'x'.repeat(33),
    'non ASCII': 'caf\u00e9',
  };
  for (const [name, value] of Object.entries(cases)) {
    assert.equal(commandOf(['--instance', value]), 'error', name);
  }
  assert.equal(commandOf(['--instance', 'x'.repeat(32)]), 'run');
  assert.equal(commandOf(['url', '--instance', 'second']), 'url');
});

test('a relative --socket is resolved against the working directory', async (t) => {
  const { configOf } = await setup(t);
  assert.equal(configOf(['--socket', 'my.sock']).socketPath, join(process.cwd(), 'my.sock'));
});

test('--root defaults to HOME, is resolved through symlinks and must be a directory', async (t) => {
  const { home, env, configOf, commandOf } = await setup(t);
  await mkdir(join(home, 'real'));
  await writeFile(join(home, 'file'), '');
  await symlink(join(home, 'real'), join(home, 'link'));
  assert.equal(configOf([]).root, home);
  assert.equal(configOf(['--root', join(home, 'link')]).root, join(home, 'real'));
  assert.equal(commandOf(['--root', join(home, 'file')]), 'error');
  assert.equal(commandOf(['--root', join(home, 'missing')]), 'error');
  assert.equal(parseCli([], { HOME: join(home, 'missing') }).command, 'error');
  assert.equal(parseCli([], env).command, 'run');
});

test('--cwd is resolved through symlinks, must be a directory and stay inside the root', async (t) => {
  const { home, configOf, commandOf } = await setup(t);
  const outside = await makeTmpDir(t);
  await mkdir(join(home, 'real'));
  await writeFile(join(home, 'file'), '');
  await symlink(join(home, 'real'), join(home, 'link'));
  await symlink(outside, join(home, 'escape'));
  assert.equal(configOf(['--cwd', join(home, 'link')]).cwd, join(home, 'real'));
  assert.equal(configOf(['--cwd', home]).cwd, home);
  const cases = {
    file: join(home, 'file'),
    missing: join(home, 'missing'),
    outside,
    'symlink out of the root': join(home, 'escape'),
    'parent of the root': dirname(home),
    'sibling with the root as prefix': `${home}-sibling`,
  };
  for (const [name, cwd] of Object.entries(cases)) {
    assert.equal(commandOf(['--cwd', cwd]), 'error', name);
  }
});

test('without --cwd the working directory is offered when it is inside the root', async (t) => {
  const { home, configOf } = await setup(t);
  const here = await realpath(process.cwd());
  assert.equal(configOf(['--root', dirname(here)]).cwd, here);
  assert.equal(configOf(['--root', home]).cwd, home);
});

test('--project is repeatable and kept raw for validation against the root', async (t) => {
  const { configOf } = await setup(t);
  assert.deepEqual(configOf(['--project', '/a', '--project', '~/b']).projects, ['/a', '~/b']);
});

test('the server name defaults to the host and --name overrides it', async (t) => {
  const { configOf } = await setup(t);
  const defaults = configOf([]);
  assert.equal(defaults.host, hostname().slice(0, NAME_MAX_CHARS));
  assert.equal(defaults.name, defaults.host);
  const named = configOf(['--name', '  build box  ']);
  assert.deepEqual([named.name, named.host], ['build box', defaults.host]);
});

test('names must be short and printable', async (t) => {
  const { commandOf } = await setup(t);
  const cases = {
    blank: '   ',
    empty: '',
    'too long': 'x'.repeat(NAME_MAX_CHARS + 1),
    newline: 'a\nb',
    escape: 'a\u001b[31mb',
    'bidi override': 'a\u202eb',
    'zero width': 'a\u200bb',
    'line separator': 'a\u2028b',
  };
  for (const [name, value] of Object.entries(cases)) {
    assert.equal(commandOf(['--name', value]), 'error', name);
  }
  assert.equal(commandOf(['--name', 'x'.repeat(NAME_MAX_CHARS)]), 'run');
  assert.equal(commandOf(['--name', '\u{1f600}'.repeat(NAME_MAX_CHARS)]), 'run');
  assert.equal(commandOf(['--name', '\u{1f600}'.repeat(NAME_MAX_CHARS + 1)]), 'error');
  assert.equal(commandOf(['--name', 'laptop é 🚀']), 'run');
});

test('--location sets where the server runs, else an SSH session says it is remote', async (t) => {
  const { env, configOf } = await setup(t);
  /** @type {Record<string, {args: string[], env: Record<string, string>, expected: boolean | null}>} */
  const cases = {
    'no hint': { args: [], env: {}, expected: null },
    'SSH_CONNECTION set': {
      args: [],
      env: { SSH_CONNECTION: '10.0.0.1 5 10.0.0.2 22' },
      expected: true,
    },
    'SSH_CLIENT set': { args: [], env: { SSH_CLIENT: '10.0.0.1 5 22' }, expected: true },
    'SSH_TTY set': { args: [], env: { SSH_TTY: '/dev/pts/0' }, expected: true },
    'an empty SSH variable': { args: [], env: { SSH_CONNECTION: '' }, expected: null },
    '--location remote': { args: ['--location', 'remote'], env: {}, expected: true },
    '--location local wins over SSH': {
      args: ['--location', 'local'],
      env: { SSH_CONNECTION: '10.0.0.1 5 10.0.0.2 22' },
      expected: false,
    },
  };
  for (const [name, { args, env: extra, expected }] of Object.entries(cases)) {
    assert.equal(configOf(args, { ...env, ...extra }).remote, expected, name);
  }
});

test('port mode', async (t) => {
  const { configOf } = await setup(t);
  const config = configOf(['--port', '9000']);
  assert.deepEqual([config.port, config.socketPath, config.urlPort], [9000, null, 9000]);
  const custom = configOf(['--port', '9000', '--url-port', '8000']);
  assert.equal(custom.urlPort, 8000);
});

test('usage errors', async (t) => {
  const { commandOf } = await setup(t);
  const cases = {
    'socket with port': ['--socket', '/tmp/s', '--port', '80'],
    'port zero': ['--port', '0'],
    'port too large': ['--port', '65536'],
    'port not a number': ['--port', 'abc'],
    'url port out of range': ['--url-port', '70000'],
    'unknown flag': ['--nope'],
    'unknown command': ['serve'],
    'two positionals': ['url', 'extra'],
    'unknown mode': ['--permission-mode', 'yolo'],
    'bypass default without flag': ['--permission-mode', 'bypassPermissions'],
    'unknown effort': ['--effort', 'turbo'],
    'a pi only effort': ['--effort', 'minimal'],
    'unknown default harness': ['--default-harness', 'codex'],
    'flag without value': ['--root'],
    'unknown location': ['--location', 'moon'],
  };
  for (const [name, args] of Object.entries(cases)) {
    assert.equal(commandOf(args), 'error', name);
  }
});

test('bypass is available only with --allow-bypass', async (t) => {
  const { configOf } = await setup(t);
  const config = configOf(['--allow-bypass', '--permission-mode', 'bypassPermissions']);
  assert.equal(config.allowBypass, true);
  assert.equal(config.permissionMode, 'bypassPermissions');
  assert.ok(config.permissionModes.includes('bypassPermissions'));
});

test('flags map onto the config', async (t) => {
  const { configOf } = await setup(t);
  const config = configOf([
    '--socket',
    '/tmp/x.sock',
    '--rotate-token',
    '--claude-path',
    '/bin/c',
    '--pi-path',
    process.execPath,
    '--debug',
    '--permission-mode',
    'plan',
    '--effort',
    'xhigh',
    '--default-harness',
    'pi',
    '--no-host-browser',
    '--no-restore',
  ]);
  assert.deepEqual(
    [
      config.socketPath,
      config.rotateToken,
      config.claudePath,
      config.piPath,
      config.debug,
      config.permissionMode,
      config.effort,
      config.defaultHarness,
      config.hostBrowser,
      config.restore,
    ],
    ['/tmp/x.sock', true, '/bin/c', process.execPath, true, 'plan', 'xhigh', 'pi', false, false],
  );
});

test('url, logfile, status, help and version commands', async (t) => {
  const { commandOf } = await setup(t);
  assert.equal(commandOf(['url']), 'url');
  assert.equal(commandOf(['logfile']), 'logfile');
  assert.equal(commandOf(['status']), 'status');
  assert.equal(commandOf(['run']), 'error');
  assert.equal(commandOf(['--help']), 'help');
  assert.equal(commandOf(['-h']), 'help');
  assert.equal(commandOf(['-v']), 'version');
  assert.equal(commandOf(['--version']), 'version');
});

/**
 * @param {number} count
 * @returns {string[]}
 */
const names = (count) => Array.from({ length: count }, (_item, i) => `VAR_${i}`);

test('--env-deny takes variable names, separated by commas or repeated, without duplicates', async (t) => {
  const { configOf } = await setup(t);
  /** @type {Record<string, {args: string[], expected: string[]}>} */
  const cases = {
    'no flag': { args: [], expected: [] },
    'an empty value': { args: ['--env-deny', ''], expected: [] },
    'one name': {
      args: ['--env-deny', 'AWS_SECRET_ACCESS_KEY'],
      expected: ['AWS_SECRET_ACCESS_KEY'],
    },
    commas: { args: ['--env-deny', 'ONE,TWO,THREE'], expected: ['ONE', 'TWO', 'THREE'] },
    'a repeated flag': {
      args: ['--env-deny', 'ONE', '--env-deny', 'TWO'],
      expected: ['ONE', 'TWO'],
    },
    'duplicates across both': {
      args: ['--env-deny', 'ONE,TWO', '--env-deny', 'TWO,ONE,THREE'],
      expected: ['ONE', 'TWO', 'THREE'],
    },
    'spaces and empty parts': { args: ['--env-deny', ' ONE , ,TWO,'], expected: ['ONE', 'TWO'] },
    'a leading underscore and digits': { args: ['--env-deny', '_x1'], expected: ['_x1'] },
    'the longest name': {
      args: ['--env-deny', 'N'.repeat(128)],
      expected: ['N'.repeat(128)],
    },
    'the most names': {
      args: ['--env-deny', names(MAX_ENV_DENY).join(',')],
      expected: names(MAX_ENV_DENY),
    },
  };
  for (const [name, { args, expected }] of Object.entries(cases)) {
    assert.deepEqual(configOf(args).envDeny, expected, name);
  }
  assert.equal(ENV_NAME_RE.test('N'.repeat(129)), false);
});

test('--env-deny refuses what is not a variable name, and too many names', async (t) => {
  const { env } = await setup(t);
  const long = 'N'.repeat(129);
  /** @type {Record<string, {args: string[], message: RegExp}>} */
  const cases = {
    'a leading digit': { args: ['--env-deny', '1BAD'], message: /not "1BAD"/ },
    'a dash': { args: ['--env-deny', 'A-B'], message: /not "A-B"/ },
    'an inner space': { args: ['--env-deny', 'A B'], message: /not "A B"/ },
    'an assignment': { args: ['--env-deny', 'KEY=value'], message: /not "KEY=value"/ },
    'one bad name among good ones': {
      args: ['--env-deny', 'GOOD,2BAD,FINE'],
      message: /not "2BAD"/,
    },
    'a bad name in a repeated flag': {
      args: ['--env-deny', 'GOOD', '--env-deny', 'bad.name'],
      message: /not "bad\.name"/,
    },
    'a name that is too long': { args: ['--env-deny', long], message: /takes variable names/ },
    'too many names': {
      args: ['--env-deny', names(MAX_ENV_DENY + 1).join(',')],
      message: new RegExp(`at most ${MAX_ENV_DENY} names`),
    },
    'too many names over several flags': {
      args: names(MAX_ENV_DENY + 1).flatMap((name) => ['--env-deny', name]),
      message: new RegExp(`at most ${MAX_ENV_DENY} names`),
    },
    'a flag without a value': {
      args: ['--env-deny'],
      message: /argument missing/,
    },
  };
  for (const [name, { args, message }] of Object.entries(cases)) {
    const parsed = parseCli(args, env);
    assert.equal(parsed.command, 'error', name);
    assert.match(/** @type {{message: string}} */ (parsed).message, message, name);
  }
  const echoed = /** @type {{message: string}} */ (parseCli(['--env-deny', long], env)).message;
  assert.equal(echoed.includes(long), false);
});

test('the instance name rule is the session name rule of scripts/pitwall.sh', async () => {
  const script = await readFile(new URL('../../scripts/pitwall.sh', import.meta.url), 'utf8');
  const rules = script
    .split('\n')
    .filter((line) => line.includes('A-Za-z0-9_-') && line.includes('{1,32}'));
  assert.equal(rules.length, 1, `one line holds the session name rule, found ${rules.length}`);
  const pattern = /'(\^[^']+\$)'/.exec(rules[0])?.[1];
  assert.equal(pattern, INSTANCE_NAME_RE.source);
});
