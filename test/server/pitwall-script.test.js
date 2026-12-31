import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  APP_DIR_NAME,
  DEFAULT_URL_PORT,
  FORWARD_LINE_PREFIX,
  INSTANCE_NAME_RE,
  INSTANCES_DIR_NAME,
  LOGIN_LINK_MARKER,
  SUN_PATH_BYTES_DARWIN,
  SUN_PATH_BYTES_OTHER,
} from '../../src/server/constants.js';
import { STRIPPED_ENV } from '../../src/server/env.js';
import { SOCKET_FILE_NAME } from '../../src/server/state-paths.js';
import { makeFileTmpDir } from '../helpers/tmp.js';

const exec = promisify(execFile);

/** @param {string} name */
const locate = (name) =>
  spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' }).stdout.trim();

const BASH = locate('bash');
const MAKE = locate('make');
const skip = BASH === '' ? 'bash is not installed' : false;
const skipMake = skip || (MAKE === '' ? 'make is not installed' : false);
// Gives the script a terminal; the script of BSD and macOS takes other arguments.
const PTY = locate('script');
const skipPty =
  skip ||
  (PTY !== '' && spawnSync(PTY, ['--version'], { encoding: 'utf8' }).stdout.includes('util-linux')
    ? false
    : 'the script of util-linux is not installed');

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const STUBS = join(REPO, 'test', 'helpers', 'stubs');
const WORK = await makeFileTmpDir();
const CHECKOUT = join(WORK, 'checkout');
const SCRIPT = join(CHECKOUT, 'scripts', 'pitwall.sh');
const SERVER_JS = join(CHECKOUT, 'bin', 'pitwall.js');
const ENV_FILE = join(CHECKOUT, '.env');
const TOOLS = join(WORK, 'tools');
const TMUX_DIR = join(WORK, 'tmux');
const HOME_DIR = join(WORK, 'home');
const NARROW_ROOT = join(WORK, 'narrow');
const CLAUDE_HOME = join(HOME_DIR, '.claude');
const LOCAL_DIR = join(HOME_DIR, '.local');
const SCRATCH = join(WORK, 'scratch');
const CLAUDE_BIN = join(WORK, 'claude-bin');
const DARWIN_BIN = join(WORK, 'darwin-bin');
const PI_BIN = join(WORK, 'pi-bin');
const BROKEN_PI_BIN = join(WORK, 'broken-pi-bin');
const PLAIN_PI = join(WORK, 'pi-plain');
const STUB_NODE = join(WORK, 'node-stub.sh');
const LOGS = {
  nodeLog: join(WORK, 'node.log'),
  nodeEnv: join(WORK, 'node-env.log'),
  tmuxLog: join(WORK, 'tmux.log'),
  tmuxEnv: join(WORK, 'tmux-env.log'),
  tmuxUp: join(WORK, 'tmux-up'),
  pane: join(WORK, 'pane.txt'),
  security: join(WORK, 'security.log'),
};
const PLATFORM = `${process.platform}-${process.arch}`;
const SDK_SCOPE = join(CHECKOUT, 'node_modules', '@anthropic-ai');
const HOME_WARNING = 'warning: ROOT is your home directory; narrow ROOT in .env\n';
const URL_LINE = 'http://127.0.0.1:33044/#token=stub';
const BANNER = [
  'pitwall 0.1.0 · devbox',
  'root /home/me · default directory /home/me · permission mode auto',
  'listening on /tmp/t.sock',
  `${FORWARD_LINE_PREFIX}~/.ssh/config:  LocalForward 127.0.0.1:33044 /tmp/t.sock`,
  `${LOGIN_LINK_MARKER} run \`node bin/pitwall.js url\` (or \`make url\`)`,
].join('\n');

if (!skip) {
  await Promise.all(
    [
      join(CHECKOUT, 'scripts'),
      TOOLS,
      TMUX_DIR,
      HOME_DIR,
      NARROW_ROOT,
      CLAUDE_BIN,
      DARWIN_BIN,
      PI_BIN,
      BROKEN_PI_BIN,
    ].map((dir) => mkdir(dir, { recursive: true })),
  );
  await writeFile(join(CLAUDE_BIN, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await writeFile(join(PI_BIN, 'pi'), '#!/bin/sh\necho 1.11.0\n', { mode: 0o755 });
  await writeFile(join(BROKEN_PI_BIN, 'pi'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await writeFile(PLAIN_PI, '#!/bin/sh\necho 1.11.0\n', { mode: 0o644 });
  await writeFile(join(DARWIN_BIN, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 });
  await writeFile(
    join(DARWIN_BIN, 'security'),
    '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$STUB_SECURITY_LOG"\nexit "${STUB_SECURITY_EXIT:-44}"\n',
    { mode: 0o755 },
  );
  await copyFile(join(REPO, 'scripts', 'pitwall.sh'), SCRIPT);
  await Promise.all(
    ['stripped-env.js', 'sdk-binary.js'].map((file) =>
      copyFile(join(REPO, 'scripts', file), join(CHECKOUT, 'scripts', file)),
    ),
  );
  await copyFile(join(REPO, 'Makefile'), join(CHECKOUT, 'Makefile'));
  await copyFile(join(STUBS, 'tmux'), join(TMUX_DIR, 'tmux'));
  await copyFile(join(STUBS, 'node-stub.sh'), STUB_NODE);
  await Promise.all([SCRIPT, join(TMUX_DIR, 'tmux'), STUB_NODE].map((file) => chmod(file, 0o755)));
  await symlink(join(REPO, 'src'), join(CHECKOUT, 'src'));
  // The only programs the script can reach: the real tmux never can be.
  const names = [
    'bash',
    'cat',
    'dirname',
    'env',
    'grep',
    'id',
    'ls',
    'mv',
    'ps',
    'rm',
    'sed',
    'sleep',
    'tail',
    'tr',
    'uname',
    'wc',
  ];
  await Promise.all(names.map((name) => symlink(locate(name), join(TOOLS, name))));
}

const SCRIPT_TEXT = await readFile(join(REPO, 'scripts', 'pitwall.sh'), 'utf8');

/**
 * The items of a bash array assigned on one line, where "${CONFIG_KEYS[@]}" stands for the items
 * of CONFIG_KEYS.
 * @param {string} text
 * @param {string} name
 * @returns {string[]}
 */
function bashArray(text, name) {
  const items = new RegExp(`^${name}=\\((.*)\\)$`, 'm').exec(text)?.[1] ?? '';
  return items
    .split(' ')
    .flatMap((item) => (item === '"${CONFIG_KEYS[@]}"' ? bashArray(text, 'CONFIG_KEYS') : [item]));
}

const CONFIG_KEYS = bashArray(SCRIPT_TEXT, 'CONFIG_KEYS');
const SETTING_NAMES = bashArray(SCRIPT_TEXT, 'SETTING_NAMES');
const KEYS_MESSAGE = `the keys are ${CONFIG_KEYS.join(' ')}`;

/**
 * `env` gives settings the way make hands them over, as PW_<NAME>; `raw` is the environment
 * exactly as written, which is where a variable of the user's shell would sit; `path` lists
 * directories of programs that come before the stubs; `input` is what the script reads, then
 * its input ends.
 * @param {string[]} args
 * @param {{env?: Record<string, string>, raw?: Record<string, string>, tmux?: boolean, path?: string[], command?: string[], input?: string}} [options]
 */
async function runScript(
  args,
  { env = {}, raw = {}, tmux = true, path = [], command = [BASH, SCRIPT], input = '' } = {},
) {
  const [program, ...prefix] = command;
  const given = Object.fromEntries(
    Object.entries(env).map(([name, value]) => [
      SETTING_NAMES.includes(name) ? `PW_${name}` : name,
      value,
    ]),
  );
  try {
    const running = exec(program, [...prefix, ...args], {
      cwd: WORK,
      env: {
        PATH: [...path, ...(tmux ? [TMUX_DIR] : []), TOOLS].join(':'),
        HOME: HOME_DIR,
        PW_NODE: STUB_NODE,
        REAL_NODE: process.execPath,
        STUB_NODE_LOG: LOGS.nodeLog,
        STUB_NODE_ENV: LOGS.nodeEnv,
        STUB_TMUX_LOG: LOGS.tmuxLog,
        STUB_TMUX_ENV: LOGS.tmuxEnv,
        STUB_TMUX_UP: LOGS.tmuxUp,
        STUB_PANE_FILE: LOGS.pane,
        STUB_SECURITY_LOG: LOGS.security,
        ...given,
        ...raw,
      },
    });
    running.child.stdin?.end(input);
    const { stdout, stderr } = await running;
    return { status: 0, stdout, stderr };
  } catch (err) {
    const failed = /** @type {{code: number, stdout: string, stderr: string}} */ (err);
    return { status: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

/** @param {string | null} [envFile] the content of .env, none when null */
async function reset(envFile = null) {
  await Promise.all(
    [
      LOGS.nodeLog,
      `${LOGS.nodeLog}.status`,
      LOGS.nodeEnv,
      LOGS.tmuxLog,
      LOGS.tmuxEnv,
      LOGS.tmuxUp,
      LOGS.security,
      join(WORK, 'pwned'),
    ].map((file) => rm(file, { force: true })),
  );
  await chmod(join(SCRATCH, 'locked'), 0o700).catch(() => undefined);
  await Promise.all(
    [join(CHECKOUT, 'node_modules'), CLAUDE_HOME, LOCAL_DIR, SCRATCH].map((dir) =>
      rm(dir, { recursive: true, force: true }),
    ),
  );
  await mkdir(SCRATCH);
  await writeFile(LOGS.pane, '');
  await rm(ENV_FILE, { recursive: true, force: true });
  if (envFile !== null) {
    await writeFile(ENV_FILE, envFile);
  }
}

/** @returns {Promise<string[][]>} the arguments of every call the node stub received */
async function nodeCalls() {
  const text = await readFile(LOGS.nodeLog, 'utf8').catch(() => '');
  return text
    .split('\x1e')
    .slice(0, -1)
    .map((call) => call.split('\0').slice(0, -1));
}

/** @returns {Promise<string[][]>} the arguments of every call the tmux stub received */
async function tmuxCalls() {
  const text = await readFile(LOGS.tmuxLog, 'utf8').catch(() => '');
  return text
    .split('\n')
    .slice(0, -1)
    .map((line) => line.split('\x1f').slice(0, -1));
}

/** @param {string} path */
async function envNames(path) {
  const text = await readFile(path, 'utf8');
  return new Set([...text.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)=/gm)].map((match) => match[1]));
}

/** @param {string[]} words @param {string} [session] */
const tmuxCall = (words, session = 'pitwall') => ['-L', `pw-${session}`, ...words];

/** @param {string[]} call */
const verbOf = (call) => call[call[2] === '-f' ? 4 : 2];

const TAG_READ = ['show-option', '-gqv', '@pitwall'];

/** @param {string} [session] */
const tagFor = (session = 'pitwall') => `checkout=${CHECKOUT} session=${session}`;

/**
 * A tmux server is up under the label of the session. Its tag is this checkout's unless one is
 * given, and an empty tag is a server that nothing of pitwall started.
 * @param {string} [session]
 * @param {string} [tag]
 */
const tmuxUp = (session = 'pitwall', tag = tagFor(session)) => writeFile(LOGS.tmuxUp, tag);

/**
 * @param {import('node:test').TestContext} t
 * @param {boolean} [ignoreTerm]
 * @param {string[]} [extraArgs] arguments the process shows in ps
 */
async function spawnVictim(t, ignoreTerm = false, extraArgs = []) {
  const code = `${ignoreTerm ? "process.on('SIGTERM', () => {});" : ''}console.log('ready');setInterval(() => {}, 1000)`;
  const child = spawn(process.execPath, ['-e', code, ...extraArgs], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => child.kill('SIGKILL'));
  const exited = once(child, 'exit');
  await once(child.stdout, 'data');
  return { pid: String(child.pid), exited };
}

/** @param {string} pid */
function isAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

/** @type {Record<string, {envFile?: string, env?: Record<string, string>, raw?: Record<string, string>, expected: string[]}>} */
const SETTINGS = {
  defaults: { expected: [`--cwd=${HOME_DIR}`] },
  'every key from .env': {
    envFile: [
      'DIR=/srv/code/app',
      'ROOT=/srv/code',
      'PROJECTS=/p/a /p/b',
      'MODE=plan',
      'EFFORT=xhigh',
      'DEFAULT_HARNESS=pi',
      'NAME=devbox',
      'SESSION=work',
      'ARGS=--url-port 33045 --debug',
      'ENV_DENY=AWS_SECRET_ACCESS_KEY,GITHUB_TOKEN',
    ].join('\n'),
    expected: [
      '--cwd=/srv/code/app',
      '--root=/srv/code',
      '--permission-mode=plan',
      '--effort=xhigh',
      '--default-harness=pi',
      '--name=devbox',
      '--instance=work',
      '--env-deny=AWS_SECRET_ACCESS_KEY,GITHUB_TOKEN',
      '--project=/p/a',
      '--project=/p/b',
      '--url-port',
      '33045',
      '--debug',
    ],
  },
  'ROOT is the default directory': {
    envFile: 'ROOT=/srv/code',
    expected: ['--cwd=/srv/code', '--root=/srv/code'],
  },
  'comments, blank lines, CRLF, padding and no final newline': {
    envFile: '# one\r\n\r\n  NAME = devbox  \r\n#MODE=plan\r\nMODE=acceptEdits',
    expected: [`--cwd=${HOME_DIR}`, '--permission-mode=acceptEdits', '--name=devbox'],
  },
  'quoted values keep their spaces and hashes': {
    envFile: 'NAME="a b # c"\nMODE=\'plan\'\nARGS="--url-port 33045"',
    expected: [
      `--cwd=${HOME_DIR}`,
      '--permission-mode=plan',
      '--name=a b # c',
      '--url-port',
      '33045',
    ],
  },
  'a quote of the other kind is plain text': {
    envFile: `NAME="it's"\nMODE='say "hi"'`,
    expected: [`--cwd=${HOME_DIR}`, '--permission-mode=say "hi"', "--name=it's"],
  },
  'nothing is expanded': {
    envFile: 'NAME=$HOME ${HOME} $(touch pwned) `touch pwned` \\n',
    expected: [`--cwd=${HOME_DIR}`, '--name=$HOME ${HOME} $(touch pwned) `touch pwned` \\n'],
  },
  'empty values are ignored': {
    envFile: 'NAME=\nMODE=""\nSESSION=\nENV_DENY=',
    expected: [`--cwd=${HOME_DIR}`],
  },
  'the last duplicate wins': {
    envFile: 'NAME=first\nNAME=second',
    expected: [`--cwd=${HOME_DIR}`, '--name=second'],
  },
  'a leading ~ in DIR and ROOT is the home directory': {
    envFile: 'DIR=~/code\nROOT=~',
    expected: [`--cwd=${HOME_DIR}/code`, `--root=${HOME_DIR}`],
  },
  'a ~ in PROJECTS is left to the server': {
    envFile: 'PROJECTS=~/a ~/b',
    expected: [`--cwd=${HOME_DIR}`, '--project=~/a', '--project=~/b'],
  },
  'PROJECTS and ARGS are split on spaces and never globbed': {
    envFile: 'PROJECTS=/p/* /p/two\nARGS=* ?',
    expected: [`--cwd=${HOME_DIR}`, '--project=/p/*', '--project=/p/two', '*', '?'],
  },
  'words on several lines of a command line value are all kept': {
    env: { PROJECTS: '/p/a\n/p/b', ARGS: '--debug\n--url-port 33045' },
    expected: [
      `--cwd=${HOME_DIR}`,
      '--project=/p/a',
      '--project=/p/b',
      '--debug',
      '--url-port',
      '33045',
    ],
  },
  'the default SESSION adds no instance': {
    envFile: 'SESSION=pitwall',
    expected: [`--cwd=${HOME_DIR}`],
  },
  'ENV_DENY goes to the server as one value, untouched': {
    env: { ENV_DENY: 'A, B,C' },
    expected: [`--cwd=${HOME_DIR}`, '--env-deny=A, B,C'],
  },
  'ENV_DENY on the command line beats .env': {
    envFile: 'ENV_DENY=FILE',
    env: { ENV_DENY: 'CLI' },
    expected: [`--cwd=${HOME_DIR}`, '--env-deny=CLI'],
  },
  'the command line beats .env': {
    envFile: 'NAME=file\nMODE=plan',
    env: { NAME: 'cli' },
    expected: [`--cwd=${HOME_DIR}`, '--permission-mode=plan', '--name=cli'],
  },
  'an empty command line value beats .env': {
    envFile: 'NAME=file',
    env: { NAME: '' },
    expected: [`--cwd=${HOME_DIR}`],
  },
  'variables of the shell never count, with or without .env': {
    envFile: 'NAME=file\nPROJECTS=/p/file',
    raw: {
      DIR: '/shell',
      ROOT: '/shell',
      PROJECTS: '/shell',
      MODE: 'plan',
      NAME: 'shell',
      SESSION: 'shell',
      ARGS: '--shell',
      ENV_DENY: 'SHELL_VARIABLE',
      NODE: '/shell/node',
      WAIT: '1',
      LAST: '1',
      FOLLOW: '1',
    },
    expected: [`--cwd=${HOME_DIR}`, '--name=file', '--project=/p/file'],
  },
  'variables of the shell without a .env file': {
    raw: { NAME: 'shell', PROJECTS: '/shell', SESSION: 'bad session' },
    expected: [`--cwd=${HOME_DIR}`],
  },
  'the command line without a .env file': {
    env: { DIR: '/srv/a b', SESSION: 'work_2-b' },
    expected: ['--cwd=/srv/a b', '--instance=work_2-b'],
  },
  'hostile values on the command line': {
    env: {
      DIR: '/x/$(touch pwned)',
      ROOT: '/x/`touch pwned`',
      PROJECTS: '/p/; /p/touch /p/pwned',
      MODE: `it's "x"`,
      NAME: 'cost $5 $$HOME',
      ARGS: '$(touch pwned) #',
      ENV_DENY: '$(touch pwned)',
      SESSION: 'work',
    },
    expected: [
      '--cwd=/x/$(touch pwned)',
      '--root=/x/`touch pwned`',
      `--permission-mode=it's "x"`,
      '--name=cost $5 $$HOME',
      '--instance=work',
      '--env-deny=$(touch pwned)',
      '--project=/p/;',
      '--project=/p/touch',
      '--project=/p/pwned',
      '$(touch',
      'pwned)',
      '#',
    ],
  },
};

test(
  'settings reach the server as typed, from PW_ variables, .env and the defaults, never from the shell',
  { skip },
  async (t) => {
    for (const [name, { envFile = null, env = {}, raw = {}, expected }] of Object.entries(
      SETTINGS,
    )) {
      await t.test(name, async () => {
        await reset(envFile);
        const { status, stdout, stderr } = await runScript(['url'], { env, raw });
        assert.equal(status, 0, `${name}: ${stderr}`);
        assert.equal(stdout, `${URL_LINE}\n`, name);
        assert.deepEqual(await nodeCalls(), [[SERVER_JS, 'url', ...expected]], name);
        assert.equal(existsSync(join(WORK, 'pwned')), false, name);
      });
    }
  },
);

/** @type {Record<string, [string, RegExp]>} */
const ENV_FILE_ERRORS = {
  'an unknown key': ['FOO=1', new RegExp(`^\\.env line 1: unknown key FOO; ${KEYS_MESSAGE}\\n$`)],
  'a lowercase key': ['\n\ndir=/x', /^\.env line 3: unknown key dir;/],
  'a shell style export': ['export DIR=/x', /^\.env line 1: unknown key export\\ DIR;/],
  'a setting of the environment only': ['NODE=node', /unknown key NODE;/],
  WAIT: ['WAIT=5', /unknown key WAIT;/],
  'a line without =': ['DIR', /^\.env line 1: expected KEY=VALUE\n$/],
  'an empty key': ['=x', /unknown key '';/],
  'an unclosed double quote': ['NAME="abc', /^\.env line 1: missing closing "\n$/],
  'an unclosed single quote': ["MODE='abc", /^\.env line 1: missing closing '\n$/],
  'a lone quote': ['NAME="', /missing closing "/],
  'text after the closing quote': ['NAME="a" # c', /missing closing "/],
  'a quote inside quotes': ['NAME="a"b"', /unexpected " inside a quoted value/],
  'a hostile key': ['$(touch pwned)=1', /unknown key /],
};

test('a malformed .env is refused before anything runs', { skip }, async (t) => {
  for (const [name, [envFile, error]] of Object.entries(ENV_FILE_ERRORS)) {
    await t.test(name, async () => {
      for (const command of ['url', 'start', 'restart', 'serve', 'stop']) {
        await reset(envFile);
        const { status, stderr } = await runScript([command]);
        assert.equal(status, 1, `${name}: ${command}`);
        assert.match(stderr, error, `${name}: ${command}`);
        assert.deepEqual(await nodeCalls(), [], `${name}: ${command}`);
        assert.deepEqual(await tmuxCalls(), [], `${name}: ${command}`);
        assert.equal(existsSync(join(WORK, 'pwned')), false, name);
      }
    });
  }
});

test('status, logs and attach skip a bad .env line and warn', { skip }, async (t) => {
  for (const [name, [envFile]] of Object.entries(ENV_FILE_ERRORS)) {
    await t.test(name, async () => {
      for (const command of ['status', 'logs', 'attach']) {
        await reset(`SESSION=work\n${envFile}`);
        const { status, stderr } = await runScript([command], { env: { STUB_LOGFILE: LOGS.pane } });
        const label = `${name}: ${command}`;
        assert.equal(status, 0, label);
        assert.match(
          stderr,
          /^warning: \.env line \d+: .*; the lines with a problem are ignored\n$/,
          label,
        );
        assert.equal(existsSync(join(WORK, 'pwned')), false, label);
        if (command !== 'logs') {
          const labels = (await tmuxCalls()).map((call) => call[1]);
          assert.deepEqual([...new Set(labels)], ['pw-work'], `${label} keeps SESSION from .env`);
        }
      }
    });
  }
});

test('.env that is a directory is refused', { skip }, async () => {
  await reset();
  await mkdir(ENV_FILE);
  const { status, stderr } = await runScript(['url']);
  await rm(ENV_FILE, { recursive: true });
  assert.equal(status, 1);
  assert.match(stderr, /^\.env is not a readable file: /);
});

const SESSION_COMMANDS = ['start', 'stop', 'restart', 'status', 'url', 'logs', 'attach', 'serve'];
const NODE_COMMANDS = ['start', 'restart', 'status', 'url', 'logs', 'serve'];
/** @type {Record<string, {envFile?: string, env?: Record<string, string>, error: RegExp, commands: string[]}>} */
const INVALID = {
  'SESSION with a space': {
    env: { SESSION: 'a b' },
    error: /^SESSION must be 1 to 32 /,
    commands: SESSION_COMMANDS,
  },
  'SESSION with a slash': {
    env: { SESSION: 'a/b' },
    error: /^SESSION must be/,
    commands: SESSION_COMMANDS,
  },
  'SESSION with a quote': {
    env: { SESSION: "a'b" },
    error: /^SESSION must be/,
    commands: SESSION_COMMANDS,
  },
  'SESSION with a newline': {
    env: { SESSION: 'a\nb' },
    error: /^SESSION must be/,
    commands: SESSION_COMMANDS,
  },
  'SESSION too long': {
    env: { SESSION: 'a'.repeat(33) },
    error: /^SESSION must be/,
    commands: SESSION_COMMANDS,
  },
  'SESSION set empty': {
    env: { SESSION: '' },
    error: /^SESSION must be/,
    commands: SESSION_COMMANDS,
  },
  'SESSION from .env': {
    envFile: 'SESSION=a b',
    error: /^SESSION must be/,
    commands: SESSION_COMMANDS,
  },
  'SESSION default': {
    env: { SESSION: 'default' },
    error:
      /^SESSION default is reserved, it is the name tmux gives its own server; use another name\n$/,
    commands: SESSION_COMMANDS,
  },
  'SESSION default from .env': {
    envFile: 'SESSION=default',
    error: /^SESSION default is reserved/,
    commands: SESSION_COMMANDS,
  },
  'LAST not a number': {
    env: { LAST: 'ten' },
    error: /^LAST must be a number of lines/,
    commands: ['logs'],
  },
  'negative LAST': { env: { LAST: '-5' }, error: /^LAST must be/, commands: ['logs'] },
  'empty LAST': { env: { LAST: '' }, error: /^LAST must be/, commands: ['logs'] },
  'LAST too long': { env: { LAST: '1234567890' }, error: /^LAST must be/, commands: ['logs'] },
  'WAIT zero': {
    env: { WAIT: '0' },
    error: /^WAIT must be a whole number of seconds, at least 1/,
    commands: ['start', 'stop', 'restart'],
  },
  'WAIT with a leading zero': {
    env: { WAIT: '08' },
    error: /^WAIT must be a whole number/,
    commands: ['start', 'stop', 'restart'],
  },
  'WAIT not a number': {
    env: { WAIT: '1;2' },
    error: /^WAIT must be a whole number/,
    commands: ['start', 'stop', 'restart'],
  },
  'WAIT too long': {
    env: { WAIT: '10000' },
    error: /^WAIT must be at most 9999 seconds/,
    commands: ['start', 'stop', 'restart'],
  },
  'FOLLOW yes': { env: { FOLLOW: 'yes' }, error: /^FOLLOW must be empty or 1/, commands: ['logs'] },
  'a missing NODE': {
    env: { NODE: '/nonexistent/node' },
    error: /^NODE \/nonexistent\/node was not found; set NODE=/,
    commands: NODE_COMMANDS,
  },
  'an empty NODE': { env: { NODE: '' }, error: /^NODE {2}was not found/, commands: NODE_COMMANDS },
  'node 25': {
    env: { STUB_NODE_VERSION: '25.9.0' },
    error:
      /^node 25\.9\.0 is too old, pitwall needs node >=26 \(package\.json engines\); set NODE=<path to node 26 or newer>\n$/,
    commands: NODE_COMMANDS,
  },
  'node 8': {
    env: { STUB_NODE_VERSION: '8.17.0' },
    error: /^node 8\.17\.0 is too old, pitwall needs node >=26 /,
    commands: NODE_COMMANDS,
  },
  'a node that fails to report its version': {
    env: { STUB_NODE_VERSION_FAIL: '1' },
    error: /^NODE \S+ did not report a version; set NODE=<path to node 26 or newer>\n$/,
    commands: NODE_COMMANDS,
  },
  'a node that reports no version': {
    env: { STUB_NODE_VERSION: 'banana' },
    error: /^NODE \S+ did not report a version; set NODE=/,
    commands: NODE_COMMANDS,
  },
  'a node that reports nothing': {
    env: { STUB_NODE_VERSION: '' },
    error: /^NODE \S+ did not report a version; set NODE=/,
    commands: NODE_COMMANDS,
  },
  'no HOME and no DIR': {
    env: { HOME: '' },
    error: /^HOME is not set; set DIR in \.env/,
    commands: ['url', 'status', 'logs', 'serve'],
  },
  'a ~ without HOME': {
    env: { HOME: '', DIR: '~/x' },
    error: /^HOME is not set; use an absolute path/,
    commands: ['url'],
  },
};

test('invalid settings are refused before anything runs', { skip }, async (t) => {
  for (const [name, { envFile = null, env = {}, error, commands }] of Object.entries(INVALID)) {
    await t.test(name, async () => {
      for (const command of commands) {
        await reset(envFile);
        const { status, stderr } = await runScript([command], { env });
        assert.equal(status, 1, `${name}: ${command}`);
        assert.match(stderr, error, `${name}: ${command}`);
        assert.deepEqual(await nodeCalls(), [], `${name}: ${command}`);
        assert.deepEqual(await tmuxCalls(), [], `${name}: ${command}`);
      }
    });
  }
});

test('valid settings are accepted', { skip }, async (t) => {
  /** @type {{env: Record<string, string>, command: string}[]} */
  const cases = [
    { env: { SESSION: 'a_b-C9' }, command: 'url' },
    { env: { SESSION: 'a'.repeat(32) }, command: 'url' },
    { env: { LAST: '0', FOLLOW: '' }, command: 'logs' },
    { env: { STUB_NODE_VERSION: '26.0.0' }, command: 'url' },
    { env: { STUB_NODE_VERSION: '27.3.1' }, command: 'url' },
    { env: { STUB_NODE_VERSION: '100.2.3' }, command: 'url' },
  ];
  for (const { env, command } of cases) {
    await t.test(`${command} ${JSON.stringify(env)}`, async () => {
      await reset();
      await writeFile(join(WORK, 'server.log'), 'one\n');
      const { status, stderr } = await runScript([command], {
        env: { STUB_LOGFILE: join(WORK, 'server.log'), ...env },
      });
      assert.equal(status, 0, `${JSON.stringify(env)}: ${stderr}`);
    });
  }
});

test('start and attach need tmux, stop and status do not', { skip }, async (t) => {
  const message = /^tmux is required; without it run "node bin\/pitwall\.js" in a terminal\n$/;
  for (const command of ['start', 'restart', 'attach']) {
    await t.test(command, async () => {
      await reset();
      const { status, stderr } = await runScript([command], { tmux: false });
      assert.equal(status, 1, command);
      assert.match(stderr, message, command);
    });
  }
  await reset();
  const stop = await runScript(['stop'], { tmux: false, env: { STUB_STATUS: 'pidfile /p' } });
  assert.equal(stop.status, 0);
  assert.equal(stop.stdout, 'pitwall is not running\n');
});

test(
  'start runs the server in a tmux server of its own and prints how to reach it',
  { skip },
  async () => {
    await reset();
    await writeFile(LOGS.pane, `${BANNER}\n`);
    const injected = Object.fromEntries(STRIPPED_ENV.map((name) => [name, 'x']));
    const { status, stdout, stderr } = await runScript(['start'], {
      env: { ...injected, SESSION: 'work' },
    });
    assert.equal(status, 0);
    assert.equal(stderr, HOME_WARNING);
    assert.equal(
      stdout,
      [
        'laptop ~/.ssh/config:  LocalForward 127.0.0.1:33044 /tmp/t.sock',
        URL_LINE,
        `running in tmux server 'pw-work' (it is not in "tmux ls"; use "tmux -L pw-work ls")`,
        'make attach SESSION=work · make stop SESSION=work · make status SESSION=work',
        '',
      ].join('\n'),
    );
    const session = (/** @type {string[]} */ words) => tmuxCall(words, 'work');
    assert.deepEqual(await tmuxCalls(), [
      session(TAG_READ),
      session([
        '-f',
        '/dev/null',
        'new-session',
        '-d',
        '-s',
        'work',
        '-c',
        CHECKOUT,
        'exec bash "$PITWALL_SELF" serve',
        ';',
        'set-option',
        '-g',
        '@pitwall',
        tagFor('work'),
        ';',
        'set-option',
        '-g',
        'remain-on-exit',
        'on',
      ]),
      session(['capture-pane', '-p', '-J', '-S', '-', '-t', 'work']),
    ]);
    assert.equal(await readFile(LOGS.tmuxUp, 'utf8'), tagFor('work'));
    assert.deepEqual(await nodeCalls(), [
      [SERVER_JS, 'url', `--cwd=${HOME_DIR}`, '--instance=work'],
    ]);

    const names = await envNames(LOGS.tmuxEnv);
    for (const name of STRIPPED_ENV) {
      assert.equal(names.has(name), false, name);
    }
    assert.equal(names.has('PW_SESSION'), true);
    assert.match(await readFile(LOGS.tmuxEnv, 'utf8'), new RegExp(`^PITWALL_SELF=${SCRIPT}$`, 'm'));
  },
);

test('the main server is named pitwall and the hint needs no SESSION', { skip }, async () => {
  await reset();
  await writeFile(LOGS.pane, `${BANNER}\n`);
  const { status, stdout } = await runScript(['start']);
  assert.equal(status, 0);
  assert.match(
    stdout,
    /running in tmux server 'pw-pitwall' \(it is not in "tmux ls"; use "tmux -L pw-pitwall ls"\)\n/,
  );
  assert.match(stdout, /\nmake attach · make stop · make status\n$/);
});

test('start with a server already running only prints how to reach it', { skip }, async () => {
  await reset();
  await tmuxUp();
  const { status, stdout, stderr } = await runScript(['start'], {
    env: { STUB_PANE_PID: '4242', STUB_STATUS: 'pidfile /s/p\npid 4242' },
  });
  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.match(
    stdout,
    new RegExp(`^pitwall is already running\\n${URL_LINE}\\nrunning in tmux server `),
  );
  const verbs = (await tmuxCalls()).map(verbOf);
  assert.deepEqual(verbs, ['show-option', 'list-panes', 'list-panes']);
});

const REPLACED_PANES = {
  'a pane that has finished': { STUB_PANE_DEAD: '1', STUB_STATUS: 'pidfile /s/p\npid 4242' },
  'a pane that runs another process': { STUB_PANE_PID: '4242', STUB_STATUS: 'pidfile /s/p' },
  'a pane next to a server outside tmux': {
    STUB_PANE_PID: '4242',
    STUB_STATUS: 'pidfile /s/p\npid 777',
  },
};

test('start replaces a tmux server whose pane does not run the server', { skip }, async (t) => {
  for (const [name, env] of Object.entries(REPLACED_PANES)) {
    await t.test(name, async () => {
      await reset();
      await tmuxUp();
      await writeFile(LOGS.pane, `${BANNER}\n`);
      const { status } = await runScript(['start'], { env });
      assert.equal(status, 0, name);
      const verbs = (await tmuxCalls()).map(verbOf);
      assert.deepEqual(verbs.slice(-3), ['kill-server', 'new-session', 'capture-pane'], name);
    });
  }
});

const BOOTING_STATUS = 'pidfile /s/p';

test('start waits for a server that has not written its pid file yet', { skip }, async (t) => {
  await reset();
  await tmuxUp();
  const booting = await spawnVictim(t, false, [SERVER_JS]);
  const { status, stdout } = await runScript(['start'], {
    env: {
      STUB_PANE_PID: booting.pid,
      STUB_STATUS: BOOTING_STATUS,
      STUB_STATUS_LATE: `${BOOTING_STATUS}\npid ${booting.pid}`,
      STUB_STATUS_LATE_AFTER: '3',
    },
  });
  assert.equal(status, 0);
  assert.match(stdout, /^pitwall is already running\n/);
  const verbs = (await tmuxCalls()).map(verbOf);
  assert.equal(verbs.includes('kill-server'), false);
  assert.equal(verbs.includes('new-session'), false);
  assert.equal(isAlive(booting.pid), true);
});

test('start replaces a booting pane once WAIT is over', { skip }, async (t) => {
  await reset();
  await tmuxUp();
  await writeFile(LOGS.pane, `${BANNER}\n`);
  const booting = await spawnVictim(t, false, [SERVER_JS]);
  const began = Date.now();
  const { status } = await runScript(['start'], {
    env: { STUB_PANE_PID: booting.pid, STUB_STATUS: BOOTING_STATUS, WAIT: '1' },
  });
  assert.equal(status, 0);
  assert.equal(Date.now() - began >= 900, true, 'waited for the pid file');
  const verbs = (await tmuxCalls()).map(verbOf);
  assert.deepEqual(verbs.slice(-3), ['kill-server', 'new-session', 'capture-pane']);
});

test(
  'start replaces at once a pane held by a process that is not the server',
  {
    skip,
  },
  async (t) => {
    await reset();
    await tmuxUp();
    await writeFile(LOGS.pane, `${BANNER}\n`);
    const other = await spawnVictim(t);
    const { status } = await runScript(['start'], {
      env: { STUB_PANE_PID: other.pid, STUB_STATUS: BOOTING_STATUS, WAIT: '20' },
    });
    assert.equal(status, 0);
    const verbs = (await tmuxCalls()).map(verbOf);
    assert.deepEqual(verbs.slice(-3), ['kill-server', 'new-session', 'capture-pane']);
  },
);

test('status says the server is starting while the pid file is missing', { skip }, async (t) => {
  await reset();
  await tmuxUp();
  const booting = await spawnVictim(t, false, [SERVER_JS]);
  const { status, stdout } = await runScript(['status'], {
    env: { STUB_PANE_PID: booting.pid, STUB_STATUS: BOOTING_STATUS },
  });
  assert.equal(status, 0);
  assert.match(stdout, /^pitwall is starting\n/);
  assert.match(stdout, /\n {2}pane +pid \d+ is starting the server, /);
  assert.doesNotMatch(stdout, /holds the tmux session/);
});

test(
  'serve gives the server the variables of the user that share a setting name',
  {
    skip,
  },
  async () => {
    await reset();
    const mine = {
      NAME: 'mine',
      ROOT: '/mine',
      NODE: '/mine/node',
      PROJECTS: '/mine/p',
      DIR: '/d',
    };
    await writeFile(LOGS.pane, `${BANNER}\n`);
    const started = await runScript(['start'], { env: { ROOT: NARROW_ROOT }, raw: mine });
    assert.equal(started.status, 0, started.stderr);
    const paneEnv = await readFile(LOGS.tmuxEnv, 'utf8');
    for (const [name, value] of Object.entries(mine)) {
      assert.match(paneEnv, new RegExp(`^PITWALL_KEEP_${name}=${value}$`, 'm'), name);
      assert.doesNotMatch(paneEnv, new RegExp(`^${name}=`, 'm'), name);
    }

    const keep = Object.fromEntries(
      Object.entries(mine).map(([name, value]) => [`PITWALL_KEEP_${name}`, value]),
    );
    const { status, stderr } = await runScript(['serve'], {
      env: { ROOT: NARROW_ROOT, NAME: 'configured' },
      raw: keep,
    });
    assert.equal(status, 0, stderr);
    const call = (await nodeCalls()).at(-1);
    assert.deepEqual(call, [
      SERVER_JS,
      `--cwd=${NARROW_ROOT}`,
      `--root=${NARROW_ROOT}`,
      '--name=configured',
    ]);
    const serverEnv = await readFile(LOGS.nodeEnv, 'utf8');
    for (const [name, value] of Object.entries(mine)) {
      assert.match(serverEnv, new RegExp(`^${name}=${value}$`, 'm'), name);
    }
    assert.doesNotMatch(serverEnv, /^(PITWALL_KEEP_|PW_)/m);
  },
);

test('a variable of the shell is still no setting', { skip }, async () => {
  await reset();
  const { status } = await runScript(['url'], { raw: { NAME: 'shell', ROOT: '/shell' } });
  assert.equal(status, 0);
  assert.deepEqual(await nodeCalls(), [[SERVER_JS, 'url', `--cwd=${HOME_DIR}`]]);
});

const START_FAILURES = {
  'a pane that finished without the login line': {
    pane: 'Error: listen EADDRINUSE\n',
    env: { STUB_PANE_DEAD: '1' },
    error: /^pitwall did not start; its output was:\nError: listen EADDRINUSE\n$/,
    cleaned: true,
  },
  'the marker in the middle of a line': {
    pane: `see ${LOGIN_LINK_MARKER} somewhere\n`,
    env: { STUB_PANE_DEAD: '1' },
    error: /^pitwall did not start; its output was:/,
    cleaned: true,
  },
  'a server that never prints the login line': {
    pane: 'starting\n',
    env: { WAIT: '1' },
    error: /^pitwall did not start; its output was:\nstarting\n/,
    cleaned: true,
  },
  'tmux failing to start': {
    pane: '',
    env: { STUB_TMUX_FAIL: 'new-session' },
    error:
      /^could not start tmux; if SESSION pitwall is already starting, another start may be running\n$/,
    cleaned: false,
  },
  'a failing list of the variables to strip': {
    pane: '',
    env: { STUB_LISTING_FAIL: '1' },
    error: /^could not list the Claude Code variables to leave out of the server environment\n$/,
    cleaned: false,
  },
  'an empty list of the variables to strip': {
    pane: '',
    env: { STUB_LISTING: '' },
    error: /^the list of variables to leave out of the server environment is empty or malformed\n$/,
    cleaned: false,
  },
  'a malformed list of the variables to strip': {
    pane: '',
    env: { STUB_LISTING: '-u A; touch pwned' },
    error: /is empty or malformed\n$/,
    cleaned: false,
  },
  'a list that names a flag': {
    pane: '',
    env: { STUB_LISTING: '-u A -x' },
    error: /is empty or malformed\n$/,
    cleaned: false,
  },
};

test('start fails clearly and leaves no tmux server behind', { skip }, async (t) => {
  for (const [name, { pane, env, error, cleaned }] of Object.entries(START_FAILURES)) {
    await t.test(name, async () => {
      await reset();
      await writeFile(LOGS.pane, pane);
      const { status, stdout, stderr } = await runScript(['start'], {
        env: { ROOT: NARROW_ROOT, ...env },
      });
      assert.equal(status, 1, name);
      assert.equal(stdout, '', name);
      assert.match(stderr, error, name);
      const verbs = (await tmuxCalls()).map(verbOf);
      assert.equal(verbs.at(-1) === 'kill-server', cleaned, name);
      assert.equal(existsSync(LOGS.tmuxUp), false, name);
      assert.equal(existsSync(join(WORK, 'pwned')), false, name);
    });
  }
});

test('stop signals the pane process, then stops the tmux server', { skip }, async (t) => {
  await reset();
  await tmuxUp();
  const victim = await spawnVictim(t);
  const { status, stdout } = await runScript(['stop'], { env: { STUB_PANE_PID: victim.pid } });
  assert.equal(status, 0);
  assert.equal(stdout, 'pitwall stopped\n');
  assert.deepEqual((await victim.exited)[1], 'SIGTERM');
  const verbs = (await tmuxCalls()).map(verbOf);
  assert.deepEqual(verbs, ['show-option', 'list-panes', 'list-panes', 'kill-server']);
});

test('stop kills a server that ignores SIGTERM once WAIT is over', { skip }, async (t) => {
  await reset();
  await tmuxUp();
  const victim = await spawnVictim(t, true);
  const { status, stdout, stderr } = await runScript(['stop'], {
    env: { STUB_PANE_PID: victim.pid, WAIT: '1' },
  });
  assert.equal(status, 0);
  assert.equal(stdout, 'pitwall stopped\n');
  assert.equal(stderr, 'pitwall ignored SIGTERM; killing it\n');
  assert.deepEqual((await victim.exited)[1], 'SIGKILL');
});

test('stop signals nothing when the pane has finished', { skip }, async (t) => {
  await reset();
  await tmuxUp();
  const victim = await spawnVictim(t);
  const { status, stdout } = await runScript(['stop'], {
    env: { STUB_PANE_PID: victim.pid, STUB_PANE_DEAD: '1' },
  });
  assert.equal(status, 0);
  assert.equal(stdout, 'the pitwall pane had already exited; removed the tmux server\n');
  assert.equal(isAlive(victim.pid), true);
});

test(
  'stop without a tmux session follows the pid file, and only a server it names',
  { skip },
  async (t) => {
    const listing = 'listen /s/tunnel.sock\nlogfile /s/pitwall.log\npidfile /s/pitwall.pid';
    const victim = await spawnVictim(t);
    const other = await spawnVictim(t);
    /** @type {Record<string, {status: string, tmux: boolean, stdout: string, stopped: boolean}>} */
    const cases = {
      'no pid file': {
        status: listing,
        tmux: true,
        stdout: 'pitwall is not running\n',
        stopped: false,
      },
      'a pid file of something else': {
        status: `${listing}\nstale ${other.pid}`,
        tmux: true,
        stdout: `ignoring /s/pitwall.pid: pid ${other.pid} is not a pitwall server\npitwall is not running\n`,
        stopped: false,
      },
      'a pid file that cannot be read': {
        status: `${listing}\nstale unreadable`,
        tmux: false,
        stdout:
          'ignoring /s/pitwall.pid: pid unreadable is not a pitwall server\npitwall is not running\n',
        stopped: false,
      },
      'a server the pid file names, tmux gone': {
        status: `${listing}\npid ${victim.pid}`,
        tmux: false,
        stdout: `no tmux session 'pitwall'; stopping pid ${victim.pid}, named by /s/pitwall.pid\npitwall stopped (pid ${victim.pid})\n`,
        stopped: true,
      },
    };
    for (const [name, { status: lines, tmux, stdout, stopped }] of Object.entries(cases)) {
      await t.test(name, async () => {
        await reset();
        const result = await runScript(['stop'], { tmux, env: { STUB_STATUS: lines } });
        assert.equal(result.status, 0, name);
        assert.equal(result.stdout, stdout, name);
        assert.deepEqual(await nodeCalls(), [[SERVER_JS, 'status', `--cwd=${HOME_DIR}`]], name);
        const verbs = (await tmuxCalls()).map(verbOf);
        assert.equal(verbs.includes('kill-server'), false, name);
        assert.equal(isAlive(victim.pid), !stopped, name);
        assert.equal(isAlive(other.pid), true, name);
      });
    }
    assert.deepEqual((await victim.exited)[1], 'SIGTERM');
  },
);

test('stop without a tmux session kills a server that ignores SIGTERM', { skip }, async (t) => {
  await reset();
  const victim = await spawnVictim(t, true);
  const { status, stderr } = await runScript(['stop'], {
    env: { STUB_STATUS: `pidfile /s/p\npid ${victim.pid}`, WAIT: '1' },
  });
  assert.equal(status, 0);
  assert.equal(stderr, 'pitwall ignored SIGTERM; killing it\n');
  assert.deepEqual((await victim.exited)[1], 'SIGKILL');
});

const STATUS_LISTING = 'listen /s/tunnel.sock\nlogfile /s/pitwall.log\npidfile /s/pitwall.pid';
const OTHER_TAG = 'checkout=/elsewhere/pitwall session=pitwall';
/** @type {Record<string, {up: boolean | {tag: string}, env: Record<string, string>, check: number, lines: string[]}>} */
const STATUS_CASES = {
  'a server in tmux': {
    up: true,
    env: { STUB_PANE_PID: '4242', STUB_STATUS: `${STATUS_LISTING}\npid 4242` },
    check: 0,
    lines: [
      'pitwall is running',
      '  pid     4242',
      `  tmux    server 'pw-pitwall', session 'pitwall' (tmux -L pw-pitwall; a plain "tmux ls" does not list it)`,
      '  tag     ours',
      '  attach  tmux -L pw-pitwall attach -t pitwall    (or make attach)',
      '  socket  /s/tunnel.sock',
      '  log     /s/pitwall.log',
      '  stop    make stop',
      '  kill    kill -9 4242; tmux -L pw-pitwall kill-server',
    ],
  },
  'another session': {
    up: true,
    env: { STUB_PANE_PID: '4242', STUB_STATUS: `${STATUS_LISTING}\npid 4242`, SESSION: 'work' },
    check: 0,
    lines: [
      'pitwall is running',
      '  pid     4242',
      `  tmux    server 'pw-work', session 'work' (tmux -L pw-work; a plain "tmux ls" does not list it)`,
      '  tag     ours',
      '  attach  tmux -L pw-work attach -t work    (or make attach SESSION=work)',
      '  socket  /s/tunnel.sock',
      '  log     /s/pitwall.log',
      '  stop    make stop SESSION=work',
      '  kill    kill -9 4242; tmux -L pw-work kill-server',
    ],
  },
  'a server only the pid file knows': {
    up: false,
    env: { STUB_STATUS: `${STATUS_LISTING}\npid 777` },
    check: 0,
    lines: [
      'pitwall is running',
      '  pid     777',
      '  tmux    none, the server was not started in tmux by this script',
      '  socket  /s/tunnel.sock',
      '  log     /s/pitwall.log',
      '  stop    make stop',
      '  kill    kill -9 777',
    ],
  },
  'a verified server next to a tmux server without the tag': {
    up: { tag: '' },
    env: { STUB_PANE_PID: '4242', STUB_STATUS: `${STATUS_LISTING}\npid 777` },
    check: 0,
    lines: [
      'pitwall is running',
      '  pid     777',
      `  tmux    none that this script owns, the server is not in tmux 'pw-pitwall'`,
      `  tag     untagged, tmux server 'pw-pitwall' was not started by pitwall and is left alone`,
      '  socket  /s/tunnel.sock',
      '  log     /s/pitwall.log',
      '  stop    make stop',
      '  kill    kill -9 777',
    ],
  },
  'a verified server next to a tmux server of another checkout': {
    up: { tag: OTHER_TAG },
    env: { STUB_PANE_PID: '4242', STUB_STATUS: `${STATUS_LISTING}\npid 777` },
    check: 0,
    lines: [
      'pitwall is running',
      '  pid     777',
      `  tmux    none that this script owns, the server is not in tmux 'pw-pitwall'`,
      `  tag     foreign, tmux server 'pw-pitwall' was started for ${OTHER_TAG} and is left alone`,
      '  socket  /s/tunnel.sock',
      '  log     /s/pitwall.log',
      '  stop    make stop',
      '  kill    kill -9 777',
    ],
  },
  'nothing running': {
    up: false,
    env: { STUB_STATUS: STATUS_LISTING },
    check: 3,
    lines: ['pitwall is not running', '  start   make start'],
  },
  'a stale pid file': {
    up: false,
    env: { STUB_STATUS: `${STATUS_LISTING}\nstale 99`, SESSION: 'work' },
    check: 3,
    lines: [
      'pitwall is not running',
      '  pidfile /s/pitwall.pid names pid 99, which is not a pitwall server (ignored)',
      '  start   make start SESSION=work',
    ],
  },
  'a verified server next to a pane of ours that runs another process': {
    up: true,
    env: { STUB_PANE_PID: '4242', STUB_STATUS: `${STATUS_LISTING}\npid 777` },
    check: 0,
    lines: [
      'pitwall is running',
      '  pid     777',
      '  pane    pid 4242 holds the tmux session, not the server (make start replaces it)',
      `  tmux    server 'pw-pitwall', session 'pitwall' (tmux -L pw-pitwall; a plain "tmux ls" does not list it)`,
      '  tag     ours',
      '  attach  tmux -L pw-pitwall attach -t pitwall    (or make attach)',
      '  socket  /s/tunnel.sock',
      '  log     /s/pitwall.log',
      '  stop    make stop',
      '  kill    kill -9 777; tmux -L pw-pitwall kill-server',
    ],
  },
  'a tmux pane that runs another process': {
    up: true,
    env: { STUB_PANE_PID: '4242', STUB_STATUS: STATUS_LISTING, SESSION: 'work' },
    check: 3,
    lines: [
      'pitwall is not running',
      '  pane    pid 4242 holds the tmux session, not the server (make start SESSION=work replaces it)',
      '  tag     ours',
      '  start   make start SESSION=work',
    ],
  },
  'a tmux server whose pane has finished': {
    up: true,
    env: { STUB_PANE_DEAD: '1', STUB_STATUS: STATUS_LISTING },
    check: 3,
    lines: ['pitwall is not running', '  tag     ours', '  start   make start'],
  },
  'nothing running next to a tmux server without the tag': {
    up: { tag: '' },
    env: { STUB_STATUS: STATUS_LISTING },
    check: 3,
    lines: [
      'pitwall is not running',
      `  tag     untagged, tmux server 'pw-pitwall' was not started by pitwall and is left alone`,
      '  start   make start',
    ],
  },
};

test(
  'status says where the server runs and how to stop it, and --check tells in its exit status',
  { skip },
  async (t) => {
    for (const [name, { up, env, check, lines }] of Object.entries(STATUS_CASES)) {
      await t.test(name, async () => {
        /** @type {[string[], number][]} */
        const runs = [
          [['status'], 0],
          [['status', '--check'], check],
        ];
        for (const [args, expected] of runs) {
          await reset();
          if (up !== false) {
            const session = env.SESSION ?? 'pitwall';
            await tmuxUp(session, up === true ? tagFor(session) : up.tag);
          }
          const result = await runScript(args, { env });
          assert.equal(result.status, expected, `${name}: ${args.join(' ')}`);
          assert.equal(result.stdout, `${lines.join('\n')}\n`, name);
          assert.equal(result.stderr, '', name);
          const verbs = (await tmuxCalls()).map(verbOf);
          assert.equal(verbs.includes('kill-server'), false, name);
        }
      });
    }
  },
);

test('--check only applies to status', { skip }, async (t) => {
  await reset();
  for (const command of ['start', 'stop', 'url', 'logs']) {
    await t.test(command, async () => {
      const { status, stderr } = await runScript([command, '--check']);
      assert.equal(status, 1, command);
      assert.equal(stderr, '--check only applies to status\n', command);
    });
  }
  assert.deepEqual(await tmuxCalls(), []);
});

test(
  'the tmux pane runs the server with the settings of start and removes them from its environment',
  { skip },
  async () => {
    await reset('NAME=from-file\nPROJECTS=/p/a /p/b\nROOT=~/code\nENV_DENY=A,B');
    await writeFile(LOGS.pane, `${BANNER}\n`);
    const started = await runScript(['start', '--session', 'work', '--mode=plan'], {
      env: { WAIT: '3', LAST: '5', FOLLOW: '1' },
    });
    assert.equal(started.status, 0, started.stderr);
    const created = (await tmuxCalls()).find((call) => verbOf(call) === 'new-session') ?? [];
    const command = created[created.indexOf(CHECKOUT) + 1];
    assert.equal(command, 'exec bash "$PITWALL_SELF" serve');

    // what the tmux server, and so its pane, inherits from start
    const inherited = Object.fromEntries(
      (await readFile(LOGS.tmuxEnv, 'utf8'))
        .split('\n')
        .filter((line) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    assert.equal(inherited.PW_SESSION, 'work');
    assert.equal(inherited.PW_MODE, 'plan');

    await rm(LOGS.nodeLog, { force: true });
    const makeState = {
      MAKEFLAGS: ' -- PROJECTS=/from/make',
      MFLAGS: '-',
      MAKELEVEL: '1',
      MAKEOVERRIDES: '${-*-command-variables-*-}',
      MAKE_TERMOUT: '/dev/pts/0',
      MAKE_TERMERR: '/dev/pts/0',
    };
    const { status, stderr } = await runScript([], {
      command: [locate('sh'), '-c', command],
      raw: { ...inherited, ...makeState },
    });
    assert.equal(status, 0, stderr);
    assert.deepEqual(await nodeCalls(), [
      [
        SERVER_JS,
        `--cwd=${HOME_DIR}/code`,
        `--root=${HOME_DIR}/code`,
        '--permission-mode=plan',
        '--name=from-file',
        '--instance=work',
        '--env-deny=A,B',
        '--project=/p/a',
        '--project=/p/b',
      ],
    ]);
    const names = await envNames(LOGS.nodeEnv);
    for (const name of [
      ...SETTING_NAMES,
      ...SETTING_NAMES.map((item) => `PW_${item}`),
      ...Object.keys(makeState),
      'PITWALL_SELF',
    ]) {
      assert.equal(names.has(name), false, name);
    }
  },
);

test('logs prints the end of the log file the server names', { skip }, async (t) => {
  const file = join(WORK, 'server.log');
  const dashed = join(WORK, '-n');
  await writeFile(file, 'one\ntwo\nthree\n');
  await writeFile(dashed, 'a\nb\nc\n');
  const cases = {
    'the last two lines': { env: { LAST: '2', STUB_LOGFILE: file }, expected: 'two\nthree\n' },
    'more lines than the file has': {
      env: { LAST: '100', STUB_LOGFILE: file },
      expected: 'one\ntwo\nthree\n',
    },
    'the default of 200 lines': { env: { STUB_LOGFILE: file }, expected: 'one\ntwo\nthree\n' },
    'no line': { env: { LAST: '0', STUB_LOGFILE: file }, expected: '' },
    'a file name that looks like a flag': {
      env: { LAST: '1', STUB_LOGFILE: '-n' },
      expected: 'c\n',
    },
  };
  for (const [name, { env, expected }] of Object.entries(cases)) {
    await t.test(name, async () => {
      await reset();
      const result = await runScript(['logs'], { env });
      assert.equal(result.status, 0, name);
      assert.equal(result.stdout, expected, name);
    });
  }
  await reset();
  assert.equal((await runScript(['logs'], { env: { STUB_LOGFILE: '' } })).status, 1);
});

test(
  'attach joins the tmux server of the session without the caller TMUX variables',
  { skip },
  async () => {
    await reset();
    await tmuxUp('work');
    const { status } = await runScript(['attach'], {
      env: { SESSION: 'work', TMUX: '/tmp/tmux-1/default,1,0', TMUX_PANE: '%1' },
    });
    assert.equal(status, 0);
    assert.deepEqual(await tmuxCalls(), [
      tmuxCall(TAG_READ, 'work'),
      tmuxCall(['attach', '-t', 'work'], 'work'),
    ]);
    const names = await envNames(LOGS.tmuxEnv);
    assert.equal(names.has('TMUX'), false);
    assert.equal(names.has('TMUX_PANE'), false);
  },
);

test('restart stops, then starts', { skip }, async () => {
  await reset();
  await tmuxUp();
  await writeFile(LOGS.pane, `${BANNER}\n`);
  const { status, stdout } = await runScript(['restart'], { env: { STUB_PANE_DEAD: '1' } });
  assert.equal(status, 0);
  assert.match(stdout, /^the pitwall pane had already exited; removed the tmux server\nlaptop /);
  const verbs = (await tmuxCalls()).map(verbOf);
  assert.equal(verbs.includes('new-session'), true);
});

test('help lists the commands and needs no valid .env', { skip }, async (t) => {
  for (const args of [[], ['help'], ['--help'], ['-h']]) {
    await t.test(args.join(' ') || 'no argument', async () => {
      await reset('FOO=1');
      const { status, stdout } = await runScript(args);
      assert.equal(status, 0, args.join(' '));
      for (const word of [
        'start',
        'stop',
        'restart',
        'status',
        'url',
        'logs',
        'attach',
        'doctor',
        'init',
        ...SETTING_NAMES,
      ]) {
        assert.match(stdout, new RegExp(`^ +${word} `, 'm'), `${args.join(' ')}: ${word}`);
      }
    });
  }
});

test('an unknown command or an extra argument is refused', { skip }, async () => {
  await reset();
  const unknown = await runScript(['frobnicate']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /^usage: /);
  assert.equal(unknown.stdout, '');
  const extra = await runScript(['url', 'NAME=x']);
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /^unexpected argument NAME=x; settings are options like --name/);
  assert.deepEqual(await nodeCalls(), []);
});

/** @type {Record<string, {args: string[], env?: Record<string, string>, envFile?: string, expected: string[]}>} */
const OPTIONS = {
  'every setting as an option': {
    args: [
      '--dir',
      '/srv/code/app',
      '--root=/srv/code',
      '--projects',
      '/p/a /p/b',
      '--mode',
      'plan',
      '--effort',
      'max',
      '--default-harness=claude',
      '--name=devbox',
      '--session=work',
      '--args',
      '--url-port 33045 --debug',
      '--env-deny=AWS_SECRET_ACCESS_KEY,GITHUB_TOKEN',
    ],
    expected: [
      '--cwd=/srv/code/app',
      '--root=/srv/code',
      '--permission-mode=plan',
      '--effort=max',
      '--default-harness=claude',
      '--name=devbox',
      '--instance=work',
      '--env-deny=AWS_SECRET_ACCESS_KEY,GITHUB_TOKEN',
      '--project=/p/a',
      '--project=/p/b',
      '--url-port',
      '33045',
      '--debug',
    ],
  },
  'a value that looks like an option': {
    args: ['--name=--dir', '--mode=--x'],
    expected: [`--cwd=${HOME_DIR}`, '--permission-mode=--x', '--name=--dir'],
  },
  'an empty value': { args: ['--name='], expected: [`--cwd=${HOME_DIR}`] },
  'a value with an equals sign': {
    args: ['--name=a=b'],
    expected: [`--cwd=${HOME_DIR}`, '--name=a=b'],
  },
  'hostile values': {
    args: ['--dir', '/x/$(touch pwned)', '--name=`touch pwned`; touch pwned'],
    expected: ['--cwd=/x/$(touch pwned)', '--name=`touch pwned`; touch pwned'],
  },
  'values that start with a dash': {
    args: ['--name', '-box', '--session', '-x', '--mode=-m', '--env-deny=-E'],
    expected: [
      `--cwd=${HOME_DIR}`,
      '--permission-mode=-m',
      '--name=-box',
      '--instance=-x',
      '--env-deny=-E',
    ],
  },
  'an option beats a PW_ variable': {
    args: ['--name=option'],
    env: { NAME: 'variable' },
    expected: [`--cwd=${HOME_DIR}`, '--name=option'],
  },
  'an option beats .env': {
    args: ['--name=option'],
    envFile: 'NAME=file\nMODE=plan',
    expected: [`--cwd=${HOME_DIR}`, '--permission-mode=plan', '--name=option'],
  },
};

test('settings can be given as options', { skip }, async (t) => {
  for (const [name, { args, env = {}, envFile = null, expected }] of Object.entries(OPTIONS)) {
    await t.test(name, async () => {
      await reset(envFile);
      const result = await runScript(['url', ...args], { env });
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      assert.deepEqual(await nodeCalls(), [[SERVER_JS, 'url', ...expected]], name);
      assert.equal(existsSync(join(WORK, 'pwned')), false, name);
    });
  }
});

test('the extra settings are options too', { skip }, async () => {
  await reset();
  const file = join(WORK, 'server.log');
  await writeFile(file, 'one\ntwo\nthree\n');
  const logs = await runScript(['logs', '--last', '1'], { env: { STUB_LOGFILE: file } });
  assert.equal(logs.stdout, 'three\n');
  const node = await runScript(['url', '--node', '/nonexistent/node']);
  assert.match(node.stderr, /^NODE \/nonexistent\/node was not found/);
  const wait = await runScript(['start', '--wait', '0']);
  assert.match(wait.stderr, /^WAIT must be a whole number/);
});

/** @type {Record<string, [string[], RegExp]>} */
const BAD_OPTIONS = {
  'an unknown option': [['--nope', 'x'], /^unknown option --nope, see "help"\n$/],
  'a setting name with two dashes missing': [['name', 'x'], /^unexpected argument name;/],
  'an option without a value': [['--name'], /^--name needs a value\n$/],
  'a flag of the server': [['--url-port', '33045'], /^unknown option --url-port/],
  'an uppercase option': [['--NAME', 'x'], /^unknown option --NAME/],
};

test('a bad option is refused before anything runs', { skip }, async (t) => {
  for (const [name, [args, error]] of Object.entries(BAD_OPTIONS)) {
    await t.test(name, async () => {
      await reset();
      const { status, stderr } = await runScript(['url', ...args]);
      assert.equal(status, 1, name);
      assert.match(stderr, error, name);
      assert.deepEqual(await nodeCalls(), [], name);
    });
  }
});

test('the script reads the banner lines the server prints', { skip }, async () => {
  const text = await readFile(join(REPO, 'scripts', 'pitwall.sh'), 'utf8');
  assert.equal(text.includes(`LOGIN_MARKER='${LOGIN_LINK_MARKER}'`), true);
  assert.equal(text.includes(`FORWARD_PREFIX='${FORWARD_LINE_PREFIX}'`), true);
});

/** @param {string[]} args @param {{env?: Record<string, string>, raw?: Record<string, string>}} [options] */
function runMake(args, options = {}) {
  return runScript(args, {
    ...options,
    command: [MAKE, '--no-print-directory', '-C', CHECKOUT],
  });
}

test('every make target runs the script with its own name', { skip: skipMake }, async (t) => {
  for (const target of [
    'help',
    'start',
    'stop',
    'restart',
    'status',
    'url',
    'logs',
    'attach',
    'doctor',
    'init',
    'config',
  ]) {
    await t.test(target, async () => {
      const { status, stdout } = await runMake(['-n', target]);
      assert.equal(status, 0, target);
      assert.equal(stdout, `bash scripts/pitwall.sh ${target}\n`, target);
    });
  }
});

test(
  'make hands its command line variables to the script as typed',
  { skip: skipMake },
  async (t) => {
    const cases = {
      'a plain value': { args: ['NAME=devbox'], expected: [`--cwd=${HOME_DIR}`, '--name=devbox'] },
      spaces: {
        args: ['DIR=/tmp/a b', 'MODE=plan'],
        expected: ['--cwd=/tmp/a b', '--permission-mode=plan'],
      },
      'dollars, make functions and backticks': {
        args: ['NAME=cost $5 $$HOME $(shell touch pwned) ${HOME} `touch pwned`'],
        expected: [
          `--cwd=${HOME_DIR}`,
          '--name=cost $5 $$HOME $(shell touch pwned) ${HOME} `touch pwned`',
        ],
      },
      'a project list': {
        args: ['PROJECTS=/p/a /p/b'],
        expected: [`--cwd=${HOME_DIR}`, '--project=/p/a', '--project=/p/b'],
      },
      'an empty value': { args: ['NAME='], expected: [`--cwd=${HOME_DIR}`] },
    };
    for (const [name, { args, expected }] of Object.entries(cases)) {
      await t.test(name, async () => {
        await reset();
        const { status, stderr } = await runMake(['url', ...args]);
        assert.equal(status, 0, `${name}: ${stderr}`);
        assert.deepEqual(await nodeCalls(), [[SERVER_JS, 'url', ...expected]], name);
        assert.equal(existsSync(join(WORK, 'pwned')), false, name);
      });
    }
  },
);

test('make never hands a variable of the shell to the script', { skip: skipMake }, async () => {
  await reset('PROJECTS=/p/file');
  const raw = { NAME: 'shell', PROJECTS: '/shell', DIR: '/shell', SESSION: 'a b', LAST: 'x' };
  const { status, stderr } = await runMake(['url'], { raw });
  assert.equal(status, 0, stderr);
  assert.deepEqual(await nodeCalls(), [
    [SERVER_JS, 'url', `--cwd=${HOME_DIR}`, '--project=/p/file'],
  ]);
});

test(
  'make status prints the state and does not fail when the server is stopped',
  { skip: skipMake },
  async () => {
    await reset();
    const env = { STUB_STATUS: 'listen /s/tunnel.sock\nlogfile /s/log\npidfile /s/pid' };
    const { status, stdout, stderr } = await runMake(['status'], { env });
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^pitwall is not running\n/);
    assert.equal(stderr, '');
  },
);

const OWNERSHIP_COMMANDS = ['start', 'stop', 'restart', 'attach'];
const LABEL = 'pw-pitwall';
/** @type {Record<string, {tag: string, error: string}>} */
const UNOWNED = {
  'a server without the tag': {
    tag: '',
    error: `tmux server '${LABEL}' exists but pitwall did not start it (it has no @pitwall tag); refusing to touch it. If it is yours, stop it with: tmux -L ${LABEL} kill-server\n`,
  },
  'a server of another checkout': {
    tag: OTHER_TAG,
    error: `tmux server '${LABEL}' was started for another pitwall (@pitwall is ${OTHER_TAG}); refusing to touch it. Give this checkout another SESSION\n`,
  },
  'a tag of another session of this checkout': {
    tag: tagFor('work'),
    error: `tmux server '${LABEL}' was started for another pitwall (@pitwall is ${tagFor('work')}); refusing to touch it. Give this checkout another SESSION\n`,
  },
  'a tag that only starts like ours': {
    tag: `${tagFor()} extra`,
    error: `tmux server '${LABEL}' was started for another pitwall (@pitwall is ${tagFor()} extra); refusing to touch it. Give this checkout another SESSION\n`,
  },
  'a tag with a terminal escape': {
    tag: 'checkout=/x\u001b[31m session=y',
    error: `tmux server '${LABEL}' was started for another pitwall (@pitwall is checkout=/x?[31m session=y); refusing to touch it. Give this checkout another SESSION\n`,
  },
};

test('a tmux server that pitwall did not start is never touched', { skip }, async (t) => {
  const victim = await spawnVictim(t);
  for (const [name, { tag, error }] of Object.entries(UNOWNED)) {
    await t.test(name, async () => {
      for (const command of OWNERSHIP_COMMANDS) {
        await reset();
        await tmuxUp('pitwall', tag);
        const result = await runScript([command], {
          env: { STUB_PANE_PID: victim.pid, STUB_STATUS: `pidfile /s/p\npid ${victim.pid}` },
        });
        assert.equal(result.status, 1, `${name}: ${command}`);
        assert.equal(result.stdout, '', `${name}: ${command}`);
        assert.equal(result.stderr, error, `${name}: ${command}`);
        assert.deepEqual(
          await tmuxCalls(),
          [tmuxCall(TAG_READ)],
          `${name}: ${command} may only read the tag`,
        );
        assert.deepEqual(await nodeCalls(), [], `${name}: ${command}`);
        assert.equal(existsSync(LOGS.tmuxUp), true, `${name}: ${command}`);
        assert.equal(isAlive(victim.pid), true, `${name}: ${command}`);
      }
    });
  }
});

test('a failed start does not kill a tmux server it does not own', { skip }, async () => {
  await reset();
  await writeFile(LOGS.pane, 'Error: boom\n');
  const { status, stderr } = await runScript(['start'], {
    env: { ROOT: NARROW_ROOT, STUB_PANE_DEAD: '1', STUB_TMUX_TAG: OTHER_TAG },
  });
  assert.equal(status, 1);
  assert.match(stderr, /^pitwall did not start; its output was:\nError: boom\n$/);
  const verbs = (await tmuxCalls()).map(verbOf);
  assert.equal(verbs.includes('kill-server'), false);
  assert.equal(verbs.at(-1), 'show-option');
  assert.equal(await readFile(LOGS.tmuxUp, 'utf8'), OTHER_TAG);
});

/** @type {Record<string, {envFile?: string, env?: Record<string, string>, warned: boolean}>} */
const ROOT_WARNINGS = {
  'ROOT left unset': { warned: true },
  'ROOT set empty': { env: { ROOT: '' }, warned: true },
  'ROOT is the home directory': { env: { ROOT: HOME_DIR }, warned: true },
  'ROOT is ~': { env: { ROOT: '~' }, warned: true },
  'ROOT is ~/': { env: { ROOT: '~/' }, warned: true },
  'ROOT with a trailing slash': { env: { ROOT: `${HOME_DIR}/` }, warned: true },
  'ROOT from .env': { envFile: 'ROOT=~', warned: true },
  'a directory under the home directory': { env: { ROOT: `${HOME_DIR}/code` }, warned: false },
  'a directory named like the home directory': { env: { ROOT: `${HOME_DIR}2` }, warned: false },
  'another directory': { env: { ROOT: NARROW_ROOT }, warned: false },
  'ROOT from .env, narrow': { envFile: 'ROOT=~/code', warned: false },
};

test(
  'a session and a name that begin with a dash reach the server as flag values',
  { skip },
  async () => {
    await reset();
    await writeFile(LOGS.pane, `${BANNER}\n`);
    const env = { SESSION: '-x', NAME: '-box', ROOT: NARROW_ROOT };
    const started = await runScript(['start'], { env });
    assert.equal(started.status, 0, started.stderr);
    assert.equal(await readFile(LOGS.tmuxUp, 'utf8'), tagFor('-x'));
    const flags = [`--cwd=${NARROW_ROOT}`, `--root=${NARROW_ROOT}`, '--name=-box', '--instance=-x'];
    assert.deepEqual(await nodeCalls(), [[SERVER_JS, 'url', ...flags]]);

    await rm(LOGS.nodeLog, { force: true });
    const served = await runScript(['serve'], { env });
    assert.equal(served.status, 0, served.stderr);
    assert.deepEqual(await nodeCalls(), [[SERVER_JS, ...flags]]);
  },
);

/** @type {Record<string, {env: Record<string, string>, error: string}>} */
const RELATIVE_SETTINGS = {
  'a relative DIR': {
    env: { DIR: 'sub/dir' },
    error: "DIR must be an absolute path or start with ~, not 'sub/dir'\n",
  },
  'a DIR of another user': {
    env: { DIR: '~bob/x' },
    error: "DIR must be an absolute path or start with ~, not '~bob/x'\n",
  },
  'a relative ROOT': {
    env: { ROOT: './code' },
    error: "ROOT must be an absolute path or start with ~, not './code'\n",
  },
  'a relative PROJECTS entry': {
    env: { PROJECTS: '/p/a ../b' },
    error: "PROJECTS must be an absolute path or start with ~, not '../b'\n",
  },
};

test(
  'relative DIR, ROOT and PROJECTS are refused before anything is started',
  { skip },
  async (t) => {
    for (const [name, { env, error }] of Object.entries(RELATIVE_SETTINGS)) {
      await t.test(name, async () => {
        for (const command of ['url', 'start', 'restart']) {
          await reset();
          const result = await runScript([command], { env });
          assert.equal(result.status, 1, `${name}: ${command}`);
          assert.equal(result.stdout, '', `${name}: ${command}`);
          assert.equal(result.stderr, error, `${name}: ${command}`);
          assert.deepEqual(await nodeCalls(), [], `${name}: ${command}`);
          assert.deepEqual(await tmuxCalls(), [], `${name}: ${command}`);
        }
      });
    }
    await reset('DIR=relative');
    const fromFile = await runScript(['url']);
    assert.equal(fromFile.status, 1);
    assert.equal(fromFile.stderr, "DIR must be an absolute path or start with ~, not 'relative'\n");
  },
);

test(
  'the checkout is its real path, so a server started through a link can be stopped without it',
  { skip },
  async () => {
    await reset();
    await writeFile(LOGS.pane, `${BANNER}\n`);
    const link = join(WORK, 'checkout-link');
    await rm(link, { force: true });
    await symlink(CHECKOUT, link);
    const env = { ROOT: NARROW_ROOT };

    const started = await runScript(['start'], {
      env,
      command: [BASH, join(link, 'scripts', 'pitwall.sh')],
    });
    assert.equal(started.status, 0, started.stderr);
    assert.equal(await readFile(LOGS.tmuxUp, 'utf8'), tagFor());
    const created = (await tmuxCalls()).find((call) => verbOf(call) === 'new-session') ?? [];
    assert.equal(created[created.indexOf('-c') + 1], CHECKOUT);

    await rm(LOGS.tmuxLog, { force: true });
    const stopped = await runScript(['stop'], { env: { ...env, STUB_PANE_DEAD: '1' } });
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.equal(stopped.stderr, '');
    assert.equal(
      (await tmuxCalls()).some((call) => verbOf(call) === 'kill-server'),
      true,
    );
  },
);

test('start warns, without failing, when ROOT is the home directory', { skip }, async (t) => {
  for (const [name, { envFile = null, env = {}, warned }] of Object.entries(ROOT_WARNINGS)) {
    await t.test(name, async () => {
      await reset(envFile);
      await writeFile(LOGS.pane, `${BANNER}\n`);
      const { status, stdout, stderr } = await runScript(['start'], { env });
      assert.equal(status, 0, `${name}: ${stderr}`);
      assert.equal(stderr, warned ? HOME_WARNING : '', name);
      assert.match(
        stdout,
        /^laptop .*\nhttp:\/\/127\.0\.0\.1:33044\/#token=stub\nrunning in tmux server /,
        name,
      );
      const verbs = (await tmuxCalls()).map(verbOf);
      assert.equal(verbs.includes('new-session'), true, name);
    });
  }
});

/** @returns {Promise<string>} the pid of a process that has exited */
async function goneProcess() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await once(child, 'exit');
  return String(child.pid);
}

test('stop tolerates a server that is already gone', { skip }, async () => {
  const gone = await goneProcess();

  await reset();
  await tmuxUp();
  const inTmux = await runScript(['stop'], { env: { STUB_PANE_PID: gone } });
  assert.equal(inTmux.status, 0);
  assert.equal(inTmux.stdout, 'pitwall stopped\n');
  assert.equal(inTmux.stderr, '');
  const verbs = (await tmuxCalls()).map(verbOf);
  assert.deepEqual(verbs, ['show-option', 'list-panes', 'list-panes', 'kill-server']);

  await reset();
  const fromPidFile = await runScript(['stop'], {
    env: { STUB_STATUS: `pidfile /s/p\npid ${gone}` },
  });
  assert.equal(fromPidFile.status, 0);
  assert.equal(
    fromPidFile.stdout,
    `no tmux session 'pitwall'; stopping pid ${gone}, named by /s/p\npitwall stopped (pid ${gone})\n`,
  );
  assert.equal(fromPidFile.stderr, '');
});

test('the script keeps its constants in step with the server', { skip }, async () => {
  const text = await readFile(join(REPO, 'scripts', 'pitwall.sh'), 'utf8');
  /** @param {string} name */
  const constant = (name) => new RegExp(`^${name}='?([^'\\n]*)'?$`, 'm').exec(text)?.[1];
  assert.equal(constant('SESSION_PATTERN'), INSTANCE_NAME_RE.source);
  assert.equal(text.split(INSTANCE_NAME_RE.source).length - 1, 1, 'the pattern has one home');
  assert.equal(constant('STATE_APP_DIR'), APP_DIR_NAME);
  assert.equal(constant('STATE_INSTANCES_DIR'), INSTANCES_DIR_NAME);
  assert.equal(text.includes(`local path="$1/${SOCKET_FILE_NAME}"`), true, 'the socket file name');
  const packageJson = JSON.parse(await readFile(join(REPO, 'package.json'), 'utf8'));
  assert.equal(`>=${constant('MIN_NODE_MAJOR')}`, packageJson.engines.node);
  const bin = await readFile(join(REPO, 'bin', 'pitwall.js'), 'utf8');
  assert.equal(/^const MIN_NODE_MAJOR = (\d+);$/m.exec(bin)?.[1], constant('MIN_NODE_MAJOR'));
  // The limits leave room for the terminating NUL of sockaddr_un
  assert.equal(
    new RegExp(`^\\s+echo ${SUN_PATH_BYTES_DARWIN - 1}$`, 'm').test(text),
    true,
    'the macOS socket path limit',
  );
  assert.equal(
    new RegExp(`^\\s+echo ${SUN_PATH_BYTES_OTHER - 1}$`, 'm').test(text),
    true,
    'the other socket path limit',
  );
  assert.notEqual(
    constant('LOCAL_PORT'),
    String(DEFAULT_URL_PORT),
    'a local server leaves the forward its port',
  );
});

test(
  'make install runs npm ci, then init with its questions, then doctor',
  { skip: skipMake },
  async () => {
    const { status, stdout } = await runMake(['-n', 'install']);
    assert.equal(status, 0);
    assert.equal(
      stdout,
      'npm ci\nbash scripts/pitwall.sh init --ask\nbash scripts/pitwall.sh doctor\n',
    );
  },
);

test(
  'make keeps the plain setting names out of the script, whatever their origin',
  { skip: skipMake },
  async () => {
    const probe = join(WORK, 'probe');
    const dump = join(WORK, 'probe-env.log');
    await mkdir(join(probe, 'scripts'), { recursive: true });
    await copyFile(join(REPO, 'Makefile'), join(probe, 'Makefile'));
    await writeFile(join(probe, 'scripts', 'pitwall.sh'), `#!/bin/sh\nenv > "${dump}"\n`, {
      mode: 0o755,
    });
    const typed = Object.fromEntries(SETTING_NAMES.map((name) => [name, `typed-${name}`]));
    const exported = Object.fromEntries(SETTING_NAMES.map((name) => [name, `shell-${name}`]));
    const command = [MAKE, '--no-print-directory', '-C', probe];

    const fromCommandLine = await runScript(
      ['url', ...Object.entries(typed).map(([name, value]) => `${name}=${value}`)],
      { command },
    );
    assert.equal(fromCommandLine.status, 0, fromCommandLine.stderr);
    const typedEnv = await readFile(dump, 'utf8');
    for (const name of SETTING_NAMES) {
      assert.match(typedEnv, new RegExp(`^PW_${name}=typed-${name}$`, 'm'), name);
      assert.equal((await envNames(dump)).has(name), false, `${name} typed on the command line`);
    }

    await rm(dump);
    const fromShell = await runScript(['url'], { command, raw: exported });
    assert.equal(fromShell.status, 0, fromShell.stderr);
    for (const name of SETTING_NAMES) {
      assert.equal((await envNames(dump)).has(name), false, `${name} exported by the shell`);
    }
  },
);

const EXAMPLE_FILE = join(CHECKOUT, '.env.example');
const EXAMPLE_TEXT = '#ROOT=~/code\n';

/** @type {Record<string, {before: string | null, stdout: string, after: string}>} */
const INIT_CASES = {
  'no .env': {
    before: null,
    stdout: `created ${ENV_FILE}; the defaults apply until you uncomment a line, start with ROOT\n`,
    after: EXAMPLE_TEXT,
  },
  'an existing .env is kept': {
    before: 'ROOT=~/mine\n',
    stdout: `.env already exists, left as is: ${ENV_FILE}\n`,
    after: 'ROOT=~/mine\n',
  },
  'a malformed .env is kept too': {
    before: 'FOO=1\n',
    stdout: `.env already exists, left as is: ${ENV_FILE}\n`,
    after: 'FOO=1\n',
  },
};

test('init creates .env from .env.example only when there is none', { skip }, async (t) => {
  await writeFile(EXAMPLE_FILE, EXAMPLE_TEXT);
  try {
    for (const [name, want] of Object.entries(INIT_CASES)) {
      await t.test(name, async () => {
        await reset(want.before);
        const { status, stdout } = await runScript(['init']);
        assert.equal(status, 0, name);
        assert.equal(stdout, want.stdout, name);
        assert.equal(await readFile(ENV_FILE, 'utf8'), want.after, name);
        assert.deepEqual(await nodeCalls(), [], name);
      });
    }
  } finally {
    await rm(EXAMPLE_FILE, { force: true });
  }
});

test('init makes .env readable by its owner only', { skip }, async () => {
  await writeFile(EXAMPLE_FILE, EXAMPLE_TEXT, { mode: 0o644 });
  try {
    await reset();
    const { status } = await runScript(['init']);
    assert.equal(status, 0);
    assert.equal((await stat(ENV_FILE)).mode & 0o777, 0o600);
  } finally {
    await rm(EXAMPLE_FILE, { force: true });
  }
});

test('init refuses an argument and a missing .env.example', { skip }, async (t) => {
  await reset();
  for (const args of [['--root=/x'], ['--ask', '--ask']]) {
    await t.test(args.join(' '), async () => {
      const extra = await runScript(['init', ...args]);
      assert.equal(extra.status, 1, args.join(' '));
      assert.equal(extra.stderr, 'init takes no argument other than --ask\n', args.join(' '));
    });
  }
  const missing = await runScript(['init']);
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, `.env.example is missing from ${CHECKOUT}\n`);
  await assert.rejects(stat(ENV_FILE));
});

test('init --ask asks nothing when its input is not a terminal', { skip }, async () => {
  await writeFile(EXAMPLE_FILE, EXAMPLE_TEXT);
  try {
    await reset();
    const { status, stdout } = await runScript(['init', '--ask'], { input: '/elsewhere\n' });
    assert.equal(status, 0);
    assert.equal(stdout, INIT_CASES['no .env'].stdout);
    assert.equal(await readFile(ENV_FILE, 'utf8'), EXAMPLE_TEXT);
  } finally {
    await rm(EXAMPLE_FILE, { force: true });
  }
});

const APP_DIR = join(NARROW_ROOT, 'app');
const API_DIR = join(NARROW_ROOT, 'api');
const SAVED = `saved ${ENV_FILE}\n`;
const RESTART_HINT = 'a server that runs already takes the new settings with make restart\n';
const REMOTE_NEXT = `${SAVED}next: make start, then add the LocalForward line it prints to ~/.ssh/config on your laptop\n${RESTART_HINT}`;
const LOCAL_NEXT = `${SAVED}next: make start, then open the login link it prints in a browser on this machine\n${RESTART_HINT}`;

/** @param {string[]} answers one line each */
const lines = (...answers) => answers.map((answer) => `${answer}\n`).join('');

/** @type {Record<string, {before: string | null, input: string, after: string, path?: string[], stderr?: string, tail: string}>} */
const CONFIG_CASES = {
  'a new .env takes each answer under its example': {
    before: null,
    input: lines(NARROW_ROOT, `${APP_DIR} ${API_DIR}`, 'local', ''),
    after: `#ROOT=~/code\nROOT=${NARROW_ROOT}\nPROJECTS=${APP_DIR} ${API_DIR}\nARGS=--port=33063\n`,
    tail: LOCAL_NEXT,
  },
  'Enter keeps every value, and the other lines stay': {
    before: `# mine\nROOT=${NARROW_ROOT}\nPROJECTS=${APP_DIR}\nARGS=--debug --port 4000\nNAME=box\n`,
    input: lines('', '', '', ''),
    after: `# mine\nROOT=${NARROW_ROOT}\nPROJECTS=${APP_DIR}\nARGS=--debug --port=4000\nNAME=box\n`,
    tail: LOCAL_NEXT,
  },
  'remote drops only the port': {
    before: 'ARGS=--port=4000 --url-port 4001 --debug\n',
    input: lines(NARROW_ROOT, '-', 'remote'),
    after: `ARGS=--url-port 4001 --debug\nROOT=${NARROW_ROOT}\n`,
    tail: REMOTE_NEXT,
  },
  'local drops every flag that says where to listen': {
    before: 'ARGS=--socket /tmp/x.sock --url-port=5 --name-flag\n',
    input: lines(NARROW_ROOT, '', 'local', '4100'),
    after: `ARGS=--name-flag --port=4100\nROOT=${NARROW_ROOT}\n`,
    tail: LOCAL_NEXT,
  },
  'an empty answer for PROJECTS, - , removes it': {
    before: `PROJECTS=${APP_DIR}\nROOT=${NARROW_ROOT}\n`,
    input: lines('', '-', 'remote'),
    after: `ROOT=${NARROW_ROOT}\n`,
    tail: REMOTE_NEXT,
  },
  'the lines after the first one setting a key go': {
    before: 'ROOT=/a\n# between\nROOT=/b\n',
    input: lines(NARROW_ROOT, '', ''),
    after: `ROOT=${NARROW_ROOT}\n# between\n`,
    tail: REMOTE_NEXT,
  },
  'a refused answer is asked again': {
    before: '',
    input: lines(
      'relative',
      join(WORK, 'missing'),
      NARROW_ROOT,
      HOME_DIR,
      '-',
      'sideways',
      'local',
      '0',
      '70000',
      '4200',
    ),
    after: `ROOT=${NARROW_ROOT}\nARGS=--port=4200\n`,
    stderr:
      [
        "ROOT must be an absolute path or start with ~, not 'relative'",
        `ROOT ${join(WORK, 'missing')} is not a directory`,
        `${HOME_DIR} is not inside ROOT ${NARROW_ROOT}`,
        'answer remote or local',
        'the port must be a number from 1 to 65535',
        'the port must be a number from 1 to 65535',
      ].join('\n') + '\n',
    tail: LOCAL_NEXT,
  },
  'a PROJECTS that leaves ROOT through .. is refused, one that stays is kept': {
    before: '',
    input: lines(NARROW_ROOT, `${APP_DIR}/../../home`, `${API_DIR}/../app`, 'remote'),
    after: `ROOT=${NARROW_ROOT}\nPROJECTS=${API_DIR}/../app\n`,
    stderr: `${APP_DIR}/../../home is not inside ROOT ${NARROW_ROOT}\n`,
    tail: REMOTE_NEXT,
  },
  'the default harness is asked when pi is on the PATH': {
    before: '',
    input: lines(NARROW_ROOT, '', 'remote', 'codex', 'pi'),
    path: [PI_BIN],
    after: `ROOT=${NARROW_ROOT}\nDEFAULT_HARNESS=pi\n`,
    stderr: 'answer claude, pi or none\n',
    tail: REMOTE_NEXT,
  },
  'the default harness is asked when ARGS gives --pi-path': {
    before: `ROOT=${NARROW_ROOT}\nARGS=--pi-path=${join(PI_BIN, 'pi')}\n`,
    input: lines('', '', 'remote', 'claude'),
    after: `ROOT=${NARROW_ROOT}\nARGS=--pi-path=${join(PI_BIN, 'pi')}\nDEFAULT_HARNESS=claude\n`,
    tail: REMOTE_NEXT,
  },
  'Enter keeps the default harness': {
    before: `ROOT=${NARROW_ROOT}\nDEFAULT_HARNESS=pi\n`,
    input: lines('', '', '', ''),
    path: [PI_BIN],
    after: `ROOT=${NARROW_ROOT}\nDEFAULT_HARNESS=pi\n`,
    tail: REMOTE_NEXT,
  },
  'none removes the default harness': {
    before: `ROOT=${NARROW_ROOT}\nDEFAULT_HARNESS=pi\n`,
    input: lines('', '', '', 'none'),
    path: [PI_BIN],
    after: `ROOT=${NARROW_ROOT}\n`,
    tail: REMOTE_NEXT,
  },
  'without pi the default harness is kept and not asked': {
    before: `ROOT=${NARROW_ROOT}\nDEFAULT_HARNESS=claude\n`,
    input: lines('', '', '', 'none'),
    after: `ROOT=${NARROW_ROOT}\nDEFAULT_HARNESS=claude\n`,
    tail: REMOTE_NEXT,
  },
};

test('config saves the answers in .env and keeps the rest', { skip }, async (t) => {
  await mkdir(APP_DIR, { recursive: true });
  await mkdir(API_DIR, { recursive: true });
  await writeFile(EXAMPLE_FILE, '#ROOT=~/code\n#PROJECTS=~/a\n#ARGS=--x\n');
  try {
    for (const [name, want] of Object.entries(CONFIG_CASES)) {
      await t.test(name, async () => {
        await reset(want.before);
        const { status, stdout, stderr } = await runScript(['config'], {
          input: want.input,
          path: want.path,
        });
        assert.equal(status, 0, `${name}: ${stderr}`);
        assert.equal(stderr, want.stderr ?? '', name);
        assert.ok(stdout.endsWith(want.tail), `${name}: ${stdout}`);
        const saved = (await readFile(ENV_FILE, 'utf8'))
          .split('\n')
          .filter((line) => !['#ROOT=~/code', '#PROJECTS=~/a', '#ARGS=--x'].includes(line))
          .join('\n');
        const wanted = want.after
          .split('\n')
          .filter((line) => line !== '#ROOT=~/code')
          .join('\n');
        assert.equal(saved, wanted, name);
        assert.equal((await stat(ENV_FILE)).mode & 0o777, 0o600, name);
        assert.deepEqual(await nodeCalls(), [], name);
      });
    }
  } finally {
    await rm(EXAMPLE_FILE, { force: true });
  }
});

test('config puts each answer right under its commented example', { skip }, async () => {
  await writeFile(EXAMPLE_FILE, '#ROOT=~/code\n\n#PROJECTS=~/a\n\n#ARGS=--x\n');
  try {
    await reset();
    const { status } = await runScript(['config'], {
      input: lines(NARROW_ROOT, APP_DIR, 'local', ''),
    });
    assert.equal(status, 0);
    assert.equal(
      await readFile(ENV_FILE, 'utf8'),
      `#ROOT=~/code\nROOT=${NARROW_ROOT}\n\n#PROJECTS=~/a\nPROJECTS=${APP_DIR}\n\n#ARGS=--x\nARGS=--port=33063\n`,
    );
  } finally {
    await rm(EXAMPLE_FILE, { force: true });
  }
});

test('config offers the values given on the command line', { skip }, async () => {
  await reset('');
  const { status, stdout } = await runScript(['config', '--root', NARROW_ROOT], {
    input: lines('', '', ''),
  });
  assert.equal(status, 0);
  assert.ok(
    stdout.startsWith(`Sessions may only run inside this directory (ROOT) [${NARROW_ROOT}]: `),
  );
  assert.equal(await readFile(ENV_FILE, 'utf8'), `ROOT=${NARROW_ROOT}\n`);
});

/** @type {Record<string, {before: string, link?: boolean, input: string, stderr: string}>} */
const CONFIG_REFUSALS = {
  'no valid answer before the end of the input': {
    before: `ROOT=${join(WORK, 'gone')}\n`,
    input: '',
    stderr: `ROOT ${join(WORK, 'gone')} is not a directory\nconfig: no valid answer before the end of the input\n`,
  },
  'a .env it cannot parse': {
    before: 'FOO=1\n',
    input: '',
    stderr: `.env line 1: unknown key FOO; ${KEYS_MESSAGE}\n`,
  },
  'a .env that is a symbolic link': {
    before: 'ROOT=/x\n',
    link: true,
    input: '',
    stderr: `.env is a symbolic link, config does not replace it; edit ${ENV_FILE} by hand\n`,
  },
};

test('config changes nothing when it cannot finish', { skip }, async (t) => {
  const target = join(WORK, 'env-target');
  for (const [name, want] of Object.entries(CONFIG_REFUSALS)) {
    await t.test(name, async () => {
      await reset(want.link ? null : want.before);
      if (want.link) {
        await writeFile(target, want.before);
        await symlink(target, ENV_FILE);
      }
      const { status, stderr } = await runScript(['config'], { input: want.input });
      assert.equal(status, 1, name);
      assert.equal(stderr, want.stderr, name);
      assert.equal(await readFile(ENV_FILE, 'utf8'), want.before, name);
      await rm(target, { force: true });
    });
  }
});

test('.env.example documents every key and parses once uncommented', { skip }, async () => {
  const keys = CONFIG_KEYS;
  const example = await readFile(join(REPO, '.env.example'), 'utf8');
  const lines = example.split('\n');
  for (const key of keys) {
    const index = lines.findIndex((line) => line.startsWith(`#${key}=`));
    assert.notEqual(index, -1, `${key} has a commented default`);
    assert.match(lines[index - 1] ?? '', /^# \S/, `${key} has a comment line`);
    assert.equal(lines.filter((line) => line.includes(`${key}=`)).length, 1, key);
  }
  assert.match(example, /make VAR=value wins over this file/);
  assert.match(example, /Variables of your shell .*\n# or ROOT exported in .bashrc\) are not read/);
  assert.match(example, /only a\n# leading ~ is replaced by HOME/);
  assert.match(example, /PROJECTS and ARGS are split on spaces and take no quoting/);
  assert.equal(
    lines.slice(0, 9).every((line) => line.length <= 100),
    true,
    'the header fits 100 columns',
  );

  await reset(lines.map((line) => line.replace(/^#([A-Z_]+=)/, '$1')).join('\n'));
  const { status, stderr } = await runScript(['url']);
  assert.equal(status, 0, stderr);
  const [call] = await nodeCalls();
  assert.equal(
    call?.some((argument) => argument.startsWith('--env-deny=')),
    true,
  );
});

const SECRET_KEY = 'sk-ant-secret-key-1234';
const SECRET_TOKEN = 'oauth-secret-token-5678';
const SECRET_BODY = '{"claudeAiOauth":{"accessToken":"credential-secret-body-9012"}}';
const SECRET_NAME = 'secret-host-name';
const SECRETS = [SECRET_KEY, SECRET_TOKEN, 'credential-secret-body-9012', SECRET_NAME];
const STATE_DIR = join(LOCAL_DIR, 'state', APP_DIR_NAME);
const SOCKET_LIMIT = process.platform === 'darwin' ? 103 : 107;
const SOCKET_SUFFIX = `/${APP_DIR_NAME}/tunnel.sock`;
const NO_NODE_BINARY =
  'Claude Code binary: cannot look for it without a working node; fix: the node problem above';
const NO_SIGN_IN =
  'Claude Code sign in: none found; fix: run claude once and sign in, or set ANTHROPIC_API_KEY';

/** @param {string} dir */
const socketBytes = (dir) => Buffer.byteLength(`${dir}/tunnel.sock`);

/**
 * The SDK as npm ci leaves it: the package, and the package of this platform with its binary.
 * @param {{sdk?: boolean, binary?: {systems?: string[], cpu?: string[], file?: string | null} | null}} [options]
 */
async function installDependencies({ sdk = true, binary = {} } = {}) {
  if (sdk) {
    await mkdir(join(SDK_SCOPE, 'claude-agent-sdk'), { recursive: true });
    await writeFile(join(SDK_SCOPE, 'claude-agent-sdk', 'package.json'), '{"version":"0.3.332"}');
  }
  if (binary === null) {
    return;
  }
  const { systems = [process.platform], cpu = [process.arch], file = 'claude' } = binary;
  const dir = join(SDK_SCOPE, `claude-agent-sdk-${PLATFORM}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ os: systems, cpu }));
  if (file !== null) {
    await writeFile(join(dir, file), '#!/bin/sh\n', { mode: 0o755 });
  }
}

/** @param {string} dir */
async function signIn(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, '.credentials.json'), SECRET_BODY);
}

/**
 * @param {number} length
 * @returns {string} a directory of that many bytes under the scratch directory
 */
function pathOfLength(length) {
  let path = SCRATCH;
  while (path.length < length) {
    const rest = length - path.length;
    path = `${path}/${'x'.repeat(rest - 1 > 100 ? 99 : rest - 1)}`;
  }
  return path;
}

/** @type {Record<string, string>} */
const DOCTOR_LINES = {
  node: '✓ node 26.1.0',
  tmux: `✓ tmux ${join(TMUX_DIR, 'tmux')}`,
  dependencies: '✓ dependencies installed in node_modules',
  binary: `✓ Claude Code binary claude-agent-sdk-${PLATFORM}`,
  signIn: `✓ Claude Code sign in: .credentials.json in ${CLAUDE_HOME}`,
  session: '✓ SESSION pitwall (tmux server pw-pitwall)',
  state: `✓ state directory ${STATE_DIR} does not exist yet, the server creates it with mode 0700`,
  socket: `✓ socket path is ${socketBytes(STATE_DIR)} of ${SOCKET_LIMIT} bytes`,
  server: '✓ tmux server pw-pitwall is not running',
  envFile: '✓ .env is not there, the defaults apply',
  pi: '✓ pi: none on PATH, so sessions run on Claude Code only (optional: install pi, or give --pi-path in ARGS)',
  root: `✓ ROOT ${NARROW_ROOT}`,
  dir: `✓ DIR ${NARROW_ROOT}`,
  projects: '✓ PROJECTS 0 directories',
  config: '✓ the server accepts these settings',
};

// The server is only asked about settings that nothing above has already refused.
const CONFIG_BLOCKERS = ['node', 'session', 'pi', 'root', 'dir', 'projects'];

/** @typedef {Record<string, string | string[] | null>} DoctorChanges */

/**
 * @param {DoctorChanges} changes lines to replace, or to drop when null
 * @returns {string} what doctor prints
 */
function doctorOutput(changes) {
  /** @type {Record<string, string | string[] | null>} */
  const merged = { ...DOCTOR_LINES, ...changes };
  const blocked = CONFIG_BLOCKERS.some((key) =>
    [merged[key]].flat().some((line) => line?.startsWith('✗')),
  );
  if (blocked && !('config' in changes)) {
    merged.config = null;
  }
  const lines = Object.values(merged).flatMap((line) => (line === null ? [] : [line].flat()));
  const failed = lines.filter((line) => line.startsWith('✗')).length;
  const summary = failed > 0 ? `doctor: ${failed} failed` : 'doctor: all checks passed';
  return `${[...lines, summary].join('\n')}\n`;
}

/**
 * @typedef {object} DoctorCase
 * @property {string} [envFile]
 * @property {Record<string, string>} [env]
 * @property {string[]} [args]
 * @property {boolean} [tmux]
 * @property {string[]} [path]
 * @property {Parameters<typeof installDependencies>[0]} [dependencies]
 * @property {boolean} [signedIn] whether the credentials file of the user exists
 * @property {() => Promise<void>} [setup]
 * @property {string} [securityCall] what the macOS keychain was asked
 * @property {DoctorChanges} [lines]
 */

/** @type {Record<string, DoctorCase>} */
const DOCTOR_CASES = {
  'a healthy setup': {},
  'a healthy setup that names its session in an option': {
    args: ['--session', 'opt'],
    lines: {
      session: '✓ SESSION opt (tmux server pw-opt)',
      state: `✓ state directory ${join(STATE_DIR, 'instances', 'opt')} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${socketBytes(join(STATE_DIR, 'instances', 'opt'))} of ${SOCKET_LIMIT} bytes`,
      server: '✓ tmux server pw-opt is not running',
    },
  },
  'ROOT left at the home directory': {
    env: { ROOT: '' },
    lines: {
      root: [`✓ ROOT ${HOME_DIR}`, '! ROOT is your home directory; narrow ROOT in .env'],
      dir: `✓ DIR ${HOME_DIR}`,
    },
  },
  'node older than 26': {
    env: { STUB_NODE_VERSION: '20.19.0' },
    lines: {
      node: '✗ node: node 20.19.0 is too old, pitwall needs node >=26 (package.json engines); set NODE=<path to node 26 or newer>',
      binary: `✗ ${NO_NODE_BINARY}`,
    },
  },
  'a node that is not there': {
    env: { NODE: '/nonexistent/node' },
    lines: {
      node: '✗ node: NODE /nonexistent/node was not found; set NODE=<path to node 26 or newer>',
      binary: `✗ ${NO_NODE_BINARY}`,
    },
  },
  'no tmux': {
    tmux: false,
    lines: {
      tmux: '✗ tmux: not found; fix: install tmux (without it run "node bin/pitwall.js" in a terminal)',
      server: null,
    },
  },
  'no node_modules': {
    dependencies: { sdk: false, binary: null },
    lines: {
      dependencies:
        '✗ dependencies: node_modules has no @anthropic-ai/claude-agent-sdk; fix: npm ci',
      binary: `✗ Claude Code binary: no @anthropic-ai/claude-agent-sdk package for ${PLATFORM} with a binary in node_modules; fix: npm ci (not with --omit=optional)`,
    },
  },
  'the SDK without the package of this platform': {
    dependencies: { binary: null },
    lines: {
      binary: `✗ Claude Code binary: no @anthropic-ai/claude-agent-sdk package for ${PLATFORM} with a binary in node_modules; fix: npm ci (not with --omit=optional)`,
    },
  },
  'pi on the PATH': { path: [PI_BIN], lines: { pi: `✓ pi 1.11.0 ${join(PI_BIN, 'pi')}` } },
  'pi as the default harness': {
    env: { DEFAULT_HARNESS: 'pi' },
    path: [PI_BIN],
    lines: { pi: `✓ pi 1.11.0 ${join(PI_BIN, 'pi')}` },
  },
  'pi as the default harness without a pi': {
    env: { DEFAULT_HARNESS: 'pi' },
    lines: {
      pi: '✗ pi: none on PATH, but DEFAULT_HARNESS is pi; fix: install pi, give --pi-path in ARGS, or change DEFAULT_HARNESS',
    },
  },
  'pi given with --pi-path in ARGS, which wins over the PATH': {
    env: { ARGS: `--url-port 33045 --pi-path ${join(PI_BIN, 'pi')}` },
    path: [BROKEN_PI_BIN],
    lines: { pi: `✓ pi 1.11.0 ${join(PI_BIN, 'pi')}` },
  },
  'a --pi-path that is not an executable file': {
    env: { ARGS: `--pi-path=${PLAIN_PI}` },
    lines: {
      pi: `✗ pi: --pi-path ${PLAIN_PI} is not an executable file; fix: correct --pi-path in ARGS`,
    },
  },
  'a pi that fails to print its version': {
    path: [BROKEN_PI_BIN],
    lines: {
      pi: `! pi ${join(BROKEN_PI_BIN, 'pi')}: --version failed, so pi sessions may not start; run \`${join(BROKEN_PI_BIN, 'pi')} --version\` to see why`,
    },
  },
  'a package for another system': {
    dependencies: { binary: { systems: ['plan9'] } },
    lines: {
      binary: `✗ Claude Code binary: no @anthropic-ai/claude-agent-sdk package for ${PLATFORM} with a binary in node_modules; fix: npm ci (not with --omit=optional)`,
    },
  },
  'a package for another cpu': {
    dependencies: { binary: { cpu: ['vax'] } },
    lines: {
      binary: `✗ Claude Code binary: no @anthropic-ai/claude-agent-sdk package for ${PLATFORM} with a binary in node_modules; fix: npm ci (not with --omit=optional)`,
    },
  },
  'a package without its binary': {
    dependencies: { binary: { file: null } },
    lines: {
      binary: `✗ Claude Code binary: no @anthropic-ai/claude-agent-sdk package for ${PLATFORM} with a binary in node_modules; fix: npm ci (not with --omit=optional)`,
    },
  },
  'a package that lists several systems': {
    dependencies: { binary: { systems: ['plan9', process.platform], cpu: ['vax', process.arch] } },
  },
  'a binary of Windows': {
    dependencies: { binary: { file: 'claude.exe' } },
  },
  'no sign in': {
    signedIn: false,
    lines: { signIn: `✗ ${NO_SIGN_IN}` },
  },
  'no sign in, but a claude program': {
    signedIn: false,
    path: [CLAUDE_BIN],
    lines: {
      signIn: '! Claude Code sign in: could not verify, run `claude -p hi` to see whether it works',
    },
  },
  'an API key': {
    signedIn: false,
    env: { ANTHROPIC_API_KEY: SECRET_KEY },
    lines: { signIn: '✓ Claude Code sign in: ANTHROPIC_API_KEY is set' },
  },
  'an empty API key': {
    signedIn: false,
    env: { ANTHROPIC_API_KEY: '' },
    lines: { signIn: `✗ ${NO_SIGN_IN}` },
  },
  'an OAuth token': {
    signedIn: false,
    env: { CLAUDE_CODE_OAUTH_TOKEN: SECRET_TOKEN },
    lines: { signIn: '✓ Claude Code sign in: CLAUDE_CODE_OAUTH_TOKEN is set' },
  },
  'an apiKeyHelper': {
    signedIn: false,
    setup: async () => {
      await mkdir(CLAUDE_HOME, { recursive: true });
      await writeFile(join(CLAUDE_HOME, 'settings.json'), '{"apiKeyHelper": "/usr/bin/key"}');
    },
    lines: {
      signIn: `! Claude Code sign in: apiKeyHelper in ${CLAUDE_HOME}/settings.json, not run here, so not checked; run \`claude -p hi\` to see whether it works`,
    },
  },
  'an empty apiKeyHelper': {
    signedIn: false,
    setup: async () => {
      await mkdir(CLAUDE_HOME, { recursive: true });
      await writeFile(join(CLAUDE_HOME, 'settings.json'), '{"apiKeyHelper": ""}');
    },
    lines: { signIn: `✗ ${NO_SIGN_IN}` },
  },
  'an apiKeyHelper beside a credentials file': {
    setup: async () => {
      await writeFile(join(CLAUDE_HOME, 'settings.json'), '{"apiKeyHelper": "/usr/bin/key"}');
    },
  },
  'a server that refuses the settings': {
    env: {
      STUB_STATUS_ERROR: 'pitwall: --cwd /elsewhere is outside --root /narrow\n\nusage: pitwall',
    },
    lines: {
      config:
        '✗ the server refuses these settings: pitwall: --cwd /elsewhere is outside --root /narrow; fix: correct the settings in .env',
    },
  },
  'a .env with a bad line keeps the lines that parse': {
    envFile: 'SESSION=work\nNAME="unclosed',
    lines: {
      session: '✓ SESSION work (tmux server pw-work)',
      state: `✓ state directory ${join(STATE_DIR, 'instances', 'work')} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${socketBytes(join(STATE_DIR, 'instances', 'work'))} of ${SOCKET_LIMIT} bytes`,
      server: '✓ tmux server pw-work is not running',
      envFile: `✗ .env line 2: missing closing "; fix: correct that in ${ENV_FILE}`,
    },
  },
  'settings without an apiKeyHelper': {
    signedIn: false,
    setup: async () => {
      await mkdir(CLAUDE_HOME, { recursive: true });
      await writeFile(join(CLAUDE_HOME, 'settings.json'), '{"theme": "dark"}');
    },
    lines: { signIn: `✗ ${NO_SIGN_IN}` },
  },
  'a CLAUDE_CONFIG_DIR with the credentials': {
    signedIn: false,
    env: { CLAUDE_CONFIG_DIR: join(SCRATCH, 'config') },
    setup: () => signIn(join(SCRATCH, 'config')),
    lines: { signIn: `✓ Claude Code sign in: .credentials.json in ${join(SCRATCH, 'config')}` },
  },
  'a CLAUDE_CONFIG_DIR without them': {
    env: { CLAUDE_CONFIG_DIR: join(SCRATCH, 'empty-config') },
    lines: { signIn: `✗ ${NO_SIGN_IN}` },
  },
  'the macOS keychain item': {
    signedIn: false,
    path: [DARWIN_BIN],
    env: { STUB_SECURITY_EXIT: '0' },
    securityCall: 'find-generic-password -s Claude Code-credentials\n',
    lines: {
      signIn: '✓ Claude Code sign in: the macOS keychain item Claude Code-credentials',
      socket: `✓ socket path is ${socketBytes(STATE_DIR)} of 103 bytes`,
    },
  },
  'macOS without the keychain item': {
    signedIn: false,
    path: [DARWIN_BIN],
    securityCall: 'find-generic-password -s Claude Code-credentials\n',
    lines: {
      signIn: `✗ ${NO_SIGN_IN}`,
      socket: `✓ socket path is ${socketBytes(STATE_DIR)} of 103 bytes`,
    },
  },
  'macOS with a credentials file asks no keychain': {
    path: [DARWIN_BIN],
    lines: { socket: `✓ socket path is ${socketBytes(STATE_DIR)} of 103 bytes` },
  },
  'a private state directory': {
    setup: async () => {
      await mkdir(STATE_DIR, { recursive: true });
      await chmod(STATE_DIR, 0o700);
    },
    lines: { state: `✓ state directory ${STATE_DIR} (mode 0700, yours)` },
  },
  'a state directory open to the group': {
    setup: async () => {
      await mkdir(STATE_DIR, { recursive: true });
      await chmod(STATE_DIR, 0o750);
    },
    lines: {
      state: `✗ state directory ${STATE_DIR} has mode drwxr-x---, others can get in; fix: chmod 700 ${STATE_DIR}`,
    },
  },
  'a state directory open to everyone': {
    setup: async () => {
      await mkdir(STATE_DIR, { recursive: true });
      await chmod(STATE_DIR, 0o755);
    },
    lines: {
      state: `✗ state directory ${STATE_DIR} has mode drwxr-xr-x, others can get in; fix: chmod 700 ${STATE_DIR}`,
    },
  },
  'a state directory that is a symbolic link': {
    setup: async () => {
      await mkdir(join(LOCAL_DIR, 'state'), { recursive: true });
      await mkdir(join(SCRATCH, 'target'));
      await symlink(join(SCRATCH, 'target'), STATE_DIR);
    },
    lines: {
      state: `✗ state directory ${STATE_DIR} is a symbolic link; fix: remove it, the server makes a directory`,
    },
  },
  'a state directory that is a file': {
    setup: async () => {
      await mkdir(join(LOCAL_DIR, 'state'), { recursive: true });
      await writeFile(STATE_DIR, '');
    },
    lines: { state: `✗ state directory ${STATE_DIR} is not a directory; fix: remove it` },
  },
  XDG_STATE_HOME: {
    env: { XDG_STATE_HOME: join(SCRATCH, 'xdg') },
    lines: {
      state: `✓ state directory ${join(SCRATCH, 'xdg', APP_DIR_NAME)} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${socketBytes(join(SCRATCH, 'xdg', APP_DIR_NAME))} of ${SOCKET_LIMIT} bytes`,
    },
  },
  'a relative XDG_STATE_HOME is ignored, as the server does': {
    env: { XDG_STATE_HOME: 'relative/state' },
  },
  'a state directory that cannot be created': {
    env: { XDG_STATE_HOME: join(SCRATCH, 'locked', 'inner') },
    setup: async () => {
      await mkdir(join(SCRATCH, 'locked'));
      await chmod(join(SCRATCH, 'locked'), 0o500);
    },
    lines: {
      state: `✗ state directory ${join(SCRATCH, 'locked', 'inner', APP_DIR_NAME)} cannot be created, ${join(SCRATCH, 'locked')} is not writable; fix: make ${join(SCRATCH, 'locked')} writable or point XDG_STATE_HOME elsewhere`,
      socket: `✓ socket path is ${socketBytes(join(SCRATCH, 'locked', 'inner', APP_DIR_NAME))} of ${SOCKET_LIMIT} bytes`,
    },
  },
  'a socket path at the limit': {
    env: { XDG_STATE_HOME: pathOfLength(SOCKET_LIMIT - SOCKET_SUFFIX.length) },
    lines: {
      state: `✓ state directory ${pathOfLength(SOCKET_LIMIT - SOCKET_SUFFIX.length)}/${APP_DIR_NAME} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${SOCKET_LIMIT} of ${SOCKET_LIMIT} bytes`,
    },
  },
  'a socket path one byte over the limit': {
    env: { XDG_STATE_HOME: pathOfLength(SOCKET_LIMIT + 1 - SOCKET_SUFFIX.length) },
    lines: {
      state: `✓ state directory ${pathOfLength(SOCKET_LIMIT + 1 - SOCKET_SUFFIX.length)}/${APP_DIR_NAME} does not exist yet, the server creates it with mode 0700`,
      socket: `✗ socket path ${pathOfLength(SOCKET_LIMIT + 1 - SOCKET_SUFFIX.length)}${SOCKET_SUFFIX} is ${SOCKET_LIMIT + 1} bytes, the limit is ${SOCKET_LIMIT}; fix: shorten XDG_STATE_HOME or SESSION`,
    },
  },
  'a macOS socket path one byte over its smaller limit': {
    path: [DARWIN_BIN],
    env: { XDG_STATE_HOME: pathOfLength(104 - SOCKET_SUFFIX.length) },
    lines: {
      state: `✓ state directory ${pathOfLength(104 - SOCKET_SUFFIX.length)}/${APP_DIR_NAME} does not exist yet, the server creates it with mode 0700`,
      socket: `✗ socket path ${pathOfLength(104 - SOCKET_SUFFIX.length)}${SOCKET_SUFFIX} is 104 bytes, the limit is 103; fix: shorten XDG_STATE_HOME or SESSION`,
    },
  },
  'a tmux server that is ours': {
    setup: () => tmuxUp(),
    lines: { server: '✓ tmux server pw-pitwall is running and is ours' },
  },
  'a tmux server without the tag': {
    setup: () => tmuxUp('pitwall', ''),
    lines: {
      server: `✗ tmux server pw-pitwall was not started by pitwall (no @pitwall tag), start and stop refuse to touch it; fix: use another SESSION, or stop it with tmux -L pw-pitwall kill-server if it is yours`,
    },
  },
  'a tmux server of another checkout': {
    setup: () => tmuxUp('pitwall', OTHER_TAG),
    lines: {
      server: `✗ tmux server pw-pitwall was started for another pitwall (${OTHER_TAG}), start and stop refuse to touch it; fix: use another SESSION`,
    },
  },
  'a session of its own': {
    env: { SESSION: 'work' },
    lines: {
      session: '✓ SESSION work (tmux server pw-work)',
      state: `✓ state directory ${join(STATE_DIR, 'instances', 'work')} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${socketBytes(join(STATE_DIR, 'instances', 'work'))} of ${SOCKET_LIMIT} bytes`,
      server: '✓ tmux server pw-work is not running',
    },
  },
  'a session from .env': {
    envFile: 'SESSION=work',
    lines: {
      session: '✓ SESSION work (tmux server pw-work)',
      state: `✓ state directory ${join(STATE_DIR, 'instances', 'work')} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${socketBytes(join(STATE_DIR, 'instances', 'work'))} of ${SOCKET_LIMIT} bytes`,
      server: '✓ tmux server pw-work is not running',
      envFile: '✓ .env parses',
    },
  },
  'the command line beats .env': {
    envFile: 'SESSION=work',
    env: { SESSION: 'other' },
    lines: {
      session: '✓ SESSION other (tmux server pw-other)',
      state: `✓ state directory ${join(STATE_DIR, 'instances', 'other')} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${socketBytes(join(STATE_DIR, 'instances', 'other'))} of ${SOCKET_LIMIT} bytes`,
      server: '✓ tmux server pw-other is not running',
      envFile: '✓ .env parses',
    },
  },
  'a session with a space': {
    env: { SESSION: 'a b' },
    lines: {
      session:
        '✗ SESSION: SESSION must be 1 to 32 letters, digits, dashes or underscores; fix: change SESSION',
      state: null,
      socket: null,
      server: null,
    },
  },
  'the reserved session': {
    env: { SESSION: 'default' },
    lines: {
      session:
        '✗ SESSION: SESSION default is reserved, it is the name tmux gives its own server; use another name; fix: change SESSION',
      state: null,
      socket: null,
      server: null,
    },
  },
  'a .env that parses, whose values are never printed': {
    envFile: `NAME=${SECRET_NAME}\nENV_DENY=SOME_SECRET_VARIABLE`,
    lines: { envFile: '✓ .env parses' },
  },
  'a .env with an unknown key': {
    envFile: 'FOO=1',
    lines: {
      envFile: `✗ .env line 1: unknown key FOO; ${KEYS_MESSAGE}; fix: correct that in ${ENV_FILE}`,
    },
  },
  'a .env that is a directory': {
    setup: async () => {
      await rm(ENV_FILE, { recursive: true, force: true });
      await mkdir(ENV_FILE);
    },
    lines: {
      envFile: `✗ .env is not a readable file: ${ENV_FILE}; fix: correct that in ${ENV_FILE}`,
    },
  },
  'a broken .env does not hide the settings of the command line': {
    envFile: 'NAME="unclosed',
    env: { SESSION: 'work' },
    lines: {
      session: '✓ SESSION work (tmux server pw-work)',
      state: `✓ state directory ${join(STATE_DIR, 'instances', 'work')} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${socketBytes(join(STATE_DIR, 'instances', 'work'))} of ${SOCKET_LIMIT} bytes`,
      server: '✓ tmux server pw-work is not running',
      envFile: `✗ .env line 1: missing closing "; fix: correct that in ${ENV_FILE}`,
    },
  },
  'a ROOT that is not there': {
    env: { ROOT: join(SCRATCH, 'missing') },
    lines: {
      root: `✗ ROOT ${join(SCRATCH, 'missing')} is not a directory; fix: create it or change ROOT in .env`,
      dir: `✗ DIR ${join(SCRATCH, 'missing')} is not a directory; fix: create it or change DIR in .env`,
    },
  },
  'a ROOT that is a file': {
    env: { ROOT: join(SCRATCH, 'file') },
    setup: () => writeFile(join(SCRATCH, 'file'), ''),
    lines: {
      root: `✗ ROOT ${join(SCRATCH, 'file')} is not a directory; fix: create it or change ROOT in .env`,
      dir: `✗ DIR ${join(SCRATCH, 'file')} is not a directory; fix: create it or change DIR in .env`,
    },
  },
  'a DIR that is not there': {
    env: { DIR: join(SCRATCH, 'missing') },
    lines: {
      dir: `✗ DIR ${join(SCRATCH, 'missing')} is not a directory; fix: create it or change DIR in .env`,
    },
  },
  'a ~ in ROOT and DIR': {
    env: { ROOT: '~', DIR: '~/code' },
    setup: async () => {
      await mkdir(join(HOME_DIR, 'code'), { recursive: true });
    },
    lines: {
      root: [`✓ ROOT ${HOME_DIR}`, '! ROOT is your home directory; narrow ROOT in .env'],
      dir: `✓ DIR ${HOME_DIR}/code`,
    },
  },
  'PROJECTS that exist': {
    env: { PROJECTS: `${join(SCRATCH, 'one')} ~/two` },
    setup: async () => {
      await mkdir(join(SCRATCH, 'one'));
      await mkdir(join(HOME_DIR, 'two'), { recursive: true });
    },
    lines: { projects: '✓ PROJECTS 2 directories' },
  },
  'PROJECTS that are not there': {
    env: { PROJECTS: `${join(SCRATCH, 'none')} /nonexistent` },
    lines: {
      projects: `✗ PROJECTS has no directory named ${join(SCRATCH, 'none')} /nonexistent; fix: create them or change PROJECTS in .env`,
    },
  },
  'PROJECTS are never globbed': {
    env: { PROJECTS: '/nonexistent/*' },
    lines: {
      projects:
        '✗ PROJECTS has no directory named /nonexistent/*; fix: create them or change PROJECTS in .env',
    },
  },
  'a relative ROOT': {
    env: { ROOT: 'rel/dir' },
    lines: {
      root: "✗ ROOT must be an absolute path or start with ~, not 'rel/dir'",
      dir: null,
      projects: null,
    },
  },
  'a relative DIR': {
    env: { DIR: './sub' },
    lines: {
      root: null,
      dir: "✗ DIR must be an absolute path or start with ~, not './sub'",
      projects: null,
    },
  },
  'a relative PROJECTS entry': {
    env: { PROJECTS: `${NARROW_ROOT} ../elsewhere` },
    lines: {
      projects: "✗ PROJECTS must be an absolute path or start with ~, not '../elsewhere'",
    },
  },
  'a session that starts with a dash': {
    env: { SESSION: '-x', NAME: '-box' },
    lines: {
      session: '✓ SESSION -x (tmux server pw--x)',
      state: `✓ state directory ${join(STATE_DIR, 'instances', '-x')} does not exist yet, the server creates it with mode 0700`,
      socket: `✓ socket path is ${socketBytes(join(STATE_DIR, 'instances', '-x'))} of ${SOCKET_LIMIT} bytes`,
      server: '✓ tmux server pw--x is not running',
    },
  },
  'no HOME': {
    env: { HOME: '', ROOT: '' },
    lines: {
      signIn: `✗ ${NO_SIGN_IN}`,
      state: '✗ state directory: HOME is not set; fix: set HOME or XDG_STATE_HOME',
      socket: null,
      root: '✗ ROOT: HOME is not set; fix: set ROOT in .env',
      dir: null,
      projects: null,
    },
  },
  'several failures are all reported': {
    tmux: false,
    signedIn: false,
    env: { STUB_NODE_VERSION: '18.0.0', ROOT: join(SCRATCH, 'missing') },
    dependencies: { sdk: false, binary: null },
    lines: {
      node: '✗ node: node 18.0.0 is too old, pitwall needs node >=26 (package.json engines); set NODE=<path to node 26 or newer>',
      tmux: '✗ tmux: not found; fix: install tmux (without it run "node bin/pitwall.js" in a terminal)',
      dependencies:
        '✗ dependencies: node_modules has no @anthropic-ai/claude-agent-sdk; fix: npm ci',
      binary: `✗ ${NO_NODE_BINARY}`,
      signIn: `✗ ${NO_SIGN_IN}`,
      server: null,
      root: `✗ ROOT ${join(SCRATCH, 'missing')} is not a directory; fix: create it or change ROOT in .env`,
      dir: `✗ DIR ${join(SCRATCH, 'missing')} is not a directory; fix: create it or change DIR in .env`,
    },
  },
};

/** @param {DoctorCase} options */
async function runDoctor({
  envFile,
  env = {},
  args = [],
  tmux = true,
  path = [],
  dependencies,
  signedIn = true,
  setup,
}) {
  await reset(envFile ?? null);
  await installDependencies(dependencies);
  if (signedIn) {
    await signIn(CLAUDE_HOME);
  }
  await setup?.();
  return runScript(['doctor', ...args], { env: { ROOT: NARROW_ROOT, ...env }, tmux, path });
}

const isRoot = process.getuid?.() === 0;

test(
  'doctor judges the install, the sign in and the settings, line by line',
  { skip },
  async (t) => {
    for (const [name, options] of Object.entries(DOCTOR_CASES)) {
      const skipRoot = name === 'a state directory that cannot be created' && isRoot;
      await t.test(name, { skip: skipRoot }, async () => {
        const expected = doctorOutput(options.lines ?? {});
        const result = await runDoctor(options);
        assert.equal(result.stdout, expected, name);
        assert.equal(result.stderr, '', name);
        assert.equal(result.status, expected.includes('✗') ? 1 : 0, name);
        for (const secret of SECRETS) {
          assert.equal(
            `${result.stdout}${result.stderr}`.includes(secret),
            false,
            `${name}: ${secret}`,
          );
        }
        const asksServer = /the server (accepts|refuses) these settings/.test(expected);
        const calls = await nodeCalls();
        assert.equal(calls.length, asksServer ? 1 : 0, `${name}: only status asks the server CLI`);
        assert.equal(calls[0]?.[1] ?? 'status', 'status', name);
        const hasServerLine = (options.lines ?? {}).server !== null;
        const readsTag = options.tmux !== false && hasServerLine;
        assert.deepEqual(
          await tmuxCalls(),
          readsTag ? [tmuxCall(TAG_READ, serverSession(options))] : [],
          name,
        );
        const keychain = await readFile(LOGS.security, 'utf8').catch(() => '');
        assert.equal(keychain, options.securityCall ?? '', name);
        await chmod(join(SCRATCH, 'locked'), 0o700).catch(() => undefined);
      });
    }
  },
);

/** @param {DoctorCase} options */
function serverSession({ env = {}, args = [], envFile }) {
  const fromOption = args[0] === '--session' ? args[1] : undefined;
  const fromFile = envFile?.match(/^SESSION=(.*)$/m)?.[1];
  return fromOption ?? env.SESSION ?? fromFile ?? 'pitwall';
}

test('doctor counts the bytes of the socket path, not its characters', { skip }, async () => {
  const fixed = Buffer.byteLength(`${SCRATCH}/`) + Buffer.byteLength(SOCKET_SUFFIX);
  const need = SOCKET_LIMIT + 1 - fixed;
  const name = `${'é'.repeat(Math.floor(need / 2))}${'x'.repeat(need % 2)}`;
  const xdg = join(SCRATCH, name);
  const result = await runDoctor({ env: { LC_ALL: 'C.UTF-8', XDG_STATE_HOME: xdg } });
  assert.equal(xdg.length < SOCKET_LIMIT, true, 'short in characters');
  assert.match(
    result.stdout,
    new RegExp(
      `^✗ socket path .* is ${SOCKET_LIMIT + 1} bytes, the limit is ${SOCKET_LIMIT};`,
      'm',
    ),
  );
  assert.equal(result.status, 1);
});

test('make doctor runs the checks', { skip: skipMake }, async () => {
  await reset();
  await installDependencies();
  await signIn(CLAUDE_HOME);
  const { status, stdout, stderr } = await runMake(['doctor'], { env: { ROOT: NARROW_ROOT } });
  assert.equal(status, 0, `${stdout}${stderr}`);
  assert.equal(stdout, doctorOutput({}));
});

test('doctor colours its marks on a terminal that allows it', { skip: skipPty }, async (t) => {
  const plain = doctorOutput({
    ...DOCTOR_CASES['no tmux'].lines,
    ...DOCTOR_CASES['ROOT left at the home directory'].lines,
  });
  const colored = plain
    .replace(/^✓ /gm, '\x1b[32m✓\x1b[0m ')
    .replace(/^✗ .*$/gm, (line) => `\x1b[31m${line}\x1b[0m`)
    .replace(/^! .*$/gm, (line) => `\x1b[33m${line}\x1b[0m`);
  const cases = {
    'a terminal': { env: { TERM: 'xterm' }, want: colored },
    'NO_COLOR set': { env: { TERM: 'xterm', NO_COLOR: '1' }, want: plain },
    'NO_COLOR empty': { env: { TERM: 'xterm', NO_COLOR: '' }, want: colored },
    'a dumb terminal': { env: { TERM: 'dumb' }, want: plain },
    'no TERM': { env: {}, want: plain },
  };
  for (const [name, { env, want }] of Object.entries(cases)) {
    await t.test(name, async () => {
      await reset();
      await installDependencies();
      await signIn(CLAUDE_HOME);
      const result = await runScript([], {
        env: { ROOT: '', ...env },
        tmux: false,
        command: [PTY, '-qec', `'${BASH}' '${SCRIPT}' doctor`, '/dev/null'],
      });
      assert.equal(result.stdout.replaceAll('\r\n', '\n'), want, name);
      assert.equal(result.status, 1, name);
    });
  }
});

/** @param {string} text @param {RegExp} pattern */
const firstGroups = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1] ?? '');

test('the setting lists of every file agree', { skip }, async (t) => {
  const extra = SETTING_NAMES.filter((name) => !CONFIG_KEYS.includes(name));
  const byName = (/** @type {string[]} */ names) => [...names].sort();

  await t.test('Makefile SETTINGS', async () => {
    const makefile = await readFile(join(REPO, 'Makefile'), 'utf8');
    const listed = /^SETTINGS := (.*)$/m.exec(makefile)?.[1]?.split(' ') ?? [];
    assert.deepEqual(listed, SETTING_NAMES);
  });

  await t.test('usage text', async () => {
    await reset();
    const { stdout } = await runScript(['help']);
    const [before = '', after = ''] = stdout.split('\nsettings that .env does not take:\n');
    const configurable = before.split('\n\n').at(-1) ?? '';
    const rest = after.split('\n\n')[0] ?? '';
    const names = (/** @type {string} */ part) => firstGroups(part, /^ {2}([A-Z_]+) {2,}\S/gm);
    assert.deepEqual(names(configurable), CONFIG_KEYS);
    assert.deepEqual(names(rest), extra);
  });

  await t.test('options', async () => {
    for (const name of SETTING_NAMES) {
      await reset();
      const option = `--${name.toLowerCase().replaceAll('_', '-')}`;
      const { status, stderr } = await runScript(['url', option, 'x'], {
        env: { STUB_NODE_VERSION: '26.0.0' },
      });
      assert.doesNotMatch(stderr, /unknown option/, `${option} (${status})`);
    }
  });

  await t.test('.env.example', async () => {
    const example = await readFile(join(REPO, '.env.example'), 'utf8');
    assert.deepEqual(byName(firstGroups(example, /^#([A-Z_]+)=/gm)), byName(CONFIG_KEYS));
  });

  await t.test('README table', async () => {
    const readme = await readFile(join(REPO, 'README.md'), 'utf8');
    const rows = firstGroups(readme, /^\| `([A-Z_]+)` \|/gm);
    assert.deepEqual(byName(rows), byName(CONFIG_KEYS));
    assert.deepEqual(
      extra.filter((name) => !readme.includes(`\`${name}`)),
      [],
      'the settings of the command line only are named in the README',
    );
  });
});

test('the minimum node major is the same in the script, the entry point and package.json', async () => {
  const manifest = JSON.parse(await readFile(join(REPO, 'package.json'), 'utf8'));
  const engines = /^>=(\d+)$/.exec(manifest.engines.node)?.[1];
  const entry = await readFile(join(REPO, 'bin', 'pitwall.js'), 'utf8');
  const fromEntry = /^const MIN_NODE_MAJOR = (\d+);$/m.exec(entry)?.[1];
  const fromScript = /^MIN_NODE_MAJOR=(\d+)$/m.exec(SCRIPT_TEXT)?.[1];
  assert.notEqual(engines, undefined);
  assert.equal(fromEntry, engines);
  assert.equal(fromScript, engines);
});
