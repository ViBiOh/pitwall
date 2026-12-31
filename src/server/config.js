import { realpathSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  CLAUDE_EFFORT_LEVELS,
  DEFAULT_URL_PORT,
  ENV_NAME_RE,
  HARNESS_IDS,
  INSTANCES_DIR_NAME,
  INSTANCE_NAME_RE,
  MAX_ENV_DENY,
  MAX_PORT,
  NAME_MAX_CHARS,
  PERMISSION_MODES,
  isPortText,
  UNPRINTABLE_RE,
  asClaudeEffort,
  asHarnessId,
  asPermissionMode,
} from './constants.js';
import { isExecutableFile } from './executable.js';
import { appConfigDir, appStateDir, homeDir } from './home.js';
import { SOCKET_FILE_NAME, statePaths } from './state-paths.js';
import { isInside } from './paths.js';
import { errorMessage } from './errors.js';

export const USAGE = `Usage: pitwall [options]
       pitwall url                print the login URL and exit
       pitwall logfile            print the server log path and exit
       pitwall status             print the socket, log file and pid of the server and exit
  --root <dir>             sessions may only run inside it (default: $HOME)
  --cwd <dir>              directory offered for new sessions (default: current directory if inside the root)
  --project <dir>          favorite directory, repeatable (also read from \${XDG_CONFIG_HOME:-~/.config}/pitwall/projects)
  --name <label>           server name shown in the UI (default: hostname)
  --instance <name>        keep the socket, token and log of a second server apart (default: the main instance)
  --socket <path>          Unix socket (default: ${SOCKET_FILE_NAME} in the state directory)
  --port <n>               listen on 127.0.0.1:<n> instead of a socket
  --url-port <n>           laptop port shown in the URL (default: 33044, or --port)
  --permission-mode <m>    default for new sessions (default: permissions.defaultMode from the Claude Code settings, else auto)
  --allow-bypass           make bypassPermissions available
  --effort <level>         default for new sessions (default: effortLevel from the Claude Code settings, else medium)
  --default-harness <id>   claude or pi, selected in advance for new sessions (default: none, the New session dialog asks)
  --rotate-token           generate a new access token
  --env-deny <names>       comma separated variables that no agent gets (repeatable)
  --no-host-browser        never open MCP sign in pages with the host's browser opener ($BROWSER, xdg-open, open)
  --location <where>       local or remote, the icon next to the server name and on the app (default: remote when started over SSH)
  --no-restore             start without resuming the sessions that were live when the server last stopped
  --claude-path <path>     Claude Code executable (default: SDK bundled binary)
  --pi-path <path>         pi executable, which makes pi available next to Claude Code (default: pi on the PATH, when there is one)
  --debug                  log Claude Code stderr
  -h, --help   -v, --version
`;

/**
 * @typedef {object} Config
 * @property {string} root                real path; every session directory is inside it
 * @property {string} cwd                 real path inside the root, offered for new sessions
 * @property {string[]} projects          raw --project values
 * @property {string} home                HOME
 * @property {string} host                os.hostname(), printable and bounded
 * @property {string} name                --name, else the host
 * @property {string | null} instance     --instance
 * @property {string} stateRoot           holds the state directories of every instance
 * @property {string} stateDir            socket, token and log of this instance
 * @property {string} configDir           the favorites file lives here
 * @property {string | null} socketPath
 * @property {number | null} port
 * @property {number} urlPort
 * @property {import('../protocol.js').PermissionMode | null} permissionMode   explicit --permission-mode only
 * @property {import('../protocol.js').PermissionMode[]} permissionModes
 * @property {boolean} allowBypass
 * @property {import('../protocol.js').EffortLevel | null} effort   explicit --effort only
 * @property {import('./constants.js').HarnessId | null} defaultHarness   --default-harness, which the server refuses at start when it does not offer that harness
 * @property {boolean} rotateToken
 * @property {boolean} hostBrowser       MCP sign in pages open with the host's browser opener
 * @property {boolean | null} remote      --location, else true when started over SSH, else unknown
 * @property {boolean} restore           the sessions live at the last stop are resumed on start
 * @property {string[]} envDeny           variables left out of the environment of Claude Code, besides the ones that are always stripped
 * @property {string | null} claudePath
 * @property {string | null} piPath       explicit --pi-path only
 * @property {boolean} debug
 */
/**
 * @typedef {Omit<Config, 'permissionMode' | 'effort' | 'projects'> & {permissionMode: import('../protocol.js').PermissionMode, effort: import('../protocol.js').EffortLevel, favorites: import('./favorites.js').Favorite[]}} AppConfig
 */
/** @typedef {{command: 'run' | 'url' | 'logfile' | 'status', config: Config} | {command: 'help'} | {command: 'version'} | {command: 'error', message: string, usage: boolean}} Parsed */

const CLI_COMMANDS = ['url', 'logfile', 'status'];
const LOCATIONS = ['local', 'remote'];
const SSH_VARIABLES = ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY'];

const OPTIONS = /** @type {const} */ ({
  root: { type: 'string' },
  cwd: { type: 'string' },
  project: { type: 'string', multiple: true },
  name: { type: 'string' },
  instance: { type: 'string' },
  socket: { type: 'string' },
  port: { type: 'string' },
  'url-port': { type: 'string' },
  'permission-mode': { type: 'string' },
  'allow-bypass': { type: 'boolean' },
  effort: { type: 'string' },
  'default-harness': { type: 'string' },
  'rotate-token': { type: 'boolean' },
  'no-host-browser': { type: 'boolean' },
  location: { type: 'string' },
  'no-restore': { type: 'boolean' },
  'env-deny': { type: 'string', multiple: true },
  'claude-path': { type: 'string' },
  'pi-path': { type: 'string' },
  debug: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
});

/** @param {string | undefined} raw */
function parseInstance(raw) {
  if (raw !== undefined && !INSTANCE_NAME_RE.test(raw)) {
    throw new Error('--instance must be 1 to 32 letters, digits, dashes or underscores');
  }
  return raw ?? null;
}

/**
 * @param {string | undefined} raw
 * @param {string} name
 * @returns {number | null}
 */
function parsePort(raw, name) {
  if (raw === undefined) {
    return null;
  }
  if (!isPortText(raw)) {
    throw new Error(`${name} must be an integer from 1 to ${MAX_PORT}`);
  }
  return Number(raw);
}

/**
 * @template Choice
 * @param {string | undefined} raw
 * @param {(value: unknown) => Choice | undefined} convert
 * @param {string} flag
 * @param {readonly string[]} allowed
 * @returns {Choice | null}
 */
function parseChoice(raw, convert, flag, allowed) {
  if (raw === undefined) {
    return null;
  }
  const choice = convert(raw);
  if (choice === undefined) {
    throw new Error(`${flag} must be one of ${allowed.join(', ')}`);
  }
  return choice;
}

/** A configuration or machine problem: its message is printed without the usage text. */
class NoUsageError extends Error {}

/**
 * @param {string} dir
 * @param {string} flag
 * @returns {string}
 */
function realDirectory(dir, flag) {
  try {
    const real = realpathSync(dir);
    if (statSync(real).isDirectory()) {
      return real;
    }
  } catch {
    // Reported below, also when the directory vanishes between the two calls
  }
  throw new NoUsageError(`${flag} ${dir} is not a directory`);
}

/**
 * Checked at start, since the harness selector offers pi as soon as a path is given.
 * @param {string | undefined} path
 * @param {string} flag
 * @returns {string | null}
 */
function executableFile(path, flag) {
  if (path === undefined) {
    return null;
  }
  const absolute = resolve(path);
  if (!isExecutableFile(absolute)) {
    throw new NoUsageError(`${flag} ${path} is not an executable file`);
  }
  return absolute;
}

/**
 * @param {string | undefined} given
 * @param {string} root
 * @returns {string}
 */
function resolveCwd(given, root) {
  if (given === undefined) {
    const current = realDirectory(process.cwd(), '--cwd');
    return isInside(root, current) ? current : root;
  }
  const real = realDirectory(given, '--cwd');
  if (!isInside(root, real)) {
    throw new NoUsageError(`--cwd ${given} is outside --root ${root}`);
  }
  return real;
}

/** @param {string[] | undefined} raw */
function parseEnvDeny(raw) {
  const names = [
    ...new Set(
      (raw ?? [])
        .flatMap((value) => value.split(','))
        .map((name) => name.trim())
        .filter((name) => name !== ''),
    ),
  ];
  const bad = names.find((name) => !ENV_NAME_RE.test(name));
  if (bad !== undefined) {
    throw new Error(`--env-deny takes variable names, not "${bad.slice(0, NAME_MAX_CHARS)}"`);
  }
  if (names.length > MAX_ENV_DENY) {
    throw new Error(`--env-deny takes at most ${MAX_ENV_DENY} names`);
  }
  return names;
}

/**
 * @param {string | undefined} raw
 * @param {Record<string, string | undefined>} env
 * @returns {boolean | null}
 */
function parseRemote(raw, env) {
  if (raw === undefined) {
    // a server started outside SSH may still be remote, so only the browser can guess the rest
    return SSH_VARIABLES.some((name) => env[name]) ? true : null;
  }
  if (!LOCATIONS.includes(raw)) {
    throw new Error(`--location must be one of ${LOCATIONS.join(', ')}`);
  }
  return raw === 'remote';
}

/** @param {string | undefined} raw */
function parseName(raw) {
  if (raw === undefined) {
    return null;
  }
  const name = raw.trim();
  if (name === '' || [...name].length > NAME_MAX_CHARS || UNPRINTABLE_RE.test(name)) {
    throw new Error(`--name must be 1 to ${NAME_MAX_CHARS} printable characters`);
  }
  return name;
}

/** @param {string} text */
const printable = (text) =>
  [...text]
    .filter((char) => !UNPRINTABLE_RE.test(char))
    .slice(0, NAME_MAX_CHARS)
    .join('');

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @returns {Parsed}
 */
export function parseCli(argv, env) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    });
    if (values.help) {
      return { command: 'help' };
    }
    if (values.version) {
      return { command: 'version' };
    }
    const [given, ...extra] = positionals;
    if (extra.length > 0 || (given !== undefined && !CLI_COMMANDS.includes(given))) {
      throw new Error(`Unknown command: ${positionals.join(' ')}`);
    }
    return {
      command: /** @type {'run' | 'url' | 'logfile' | 'status'} */ (given ?? 'run'),
      config: buildConfig(values, env),
    };
  } catch (err) {
    return {
      command: 'error',
      message: errorMessage(err),
      usage: !(err instanceof NoUsageError),
    };
  }
}

/**
 * @param {Record<string, any>} values
 * @param {Record<string, string | undefined>} env
 * @returns {Config}
 */
function buildConfig(values, env) {
  const stateRoot = appStateDir(env);
  const instance = parseInstance(values.instance);
  const stateDir = instance === null ? stateRoot : join(stateRoot, INSTANCES_DIR_NAME, instance);
  const port = parsePort(values.port, '--port');
  if (port !== null && values.socket !== undefined) {
    throw new Error('--socket and --port cannot be combined');
  }
  const allowBypass = !!values['allow-bypass'];
  const permissionMode = parseChoice(
    values['permission-mode'],
    asPermissionMode,
    '--permission-mode',
    PERMISSION_MODES,
  );
  if (permissionMode === 'bypassPermissions' && !allowBypass) {
    throw new Error('--permission-mode bypassPermissions requires --allow-bypass');
  }
  const effort = parseChoice(values.effort, asClaudeEffort, '--effort', CLAUDE_EFFORT_LEVELS);
  const defaultHarness = parseChoice(
    values['default-harness'],
    asHarnessId,
    '--default-harness',
    HARNESS_IDS,
  );
  const root = realDirectory(values.root ?? homeDir(env), '--root');
  const host = printable(hostname());
  return {
    root,
    cwd: resolveCwd(values.cwd, root),
    projects: values.project ?? [],
    home: homeDir(env),
    host,
    name: parseName(values.name) ?? host,
    instance,
    stateRoot,
    stateDir,
    configDir: appConfigDir(env),
    socketPath: port === null ? resolve(values.socket ?? statePaths(stateDir).socket) : null,
    port,
    urlPort: parsePort(values['url-port'], '--url-port') ?? port ?? DEFAULT_URL_PORT,
    permissionMode,
    permissionModes: PERMISSION_MODES.filter((mode) => allowBypass || mode !== 'bypassPermissions'),
    allowBypass,
    effort,
    defaultHarness,
    rotateToken: !!values['rotate-token'],
    hostBrowser: !values['no-host-browser'],
    remote: parseRemote(values.location, env),
    restore: !values['no-restore'],
    envDeny: parseEnvDeny(values['env-deny']),
    claudePath: values['claude-path'] ?? null,
    piPath: executableFile(values['pi-path'], '--pi-path'),
    debug: !!values.debug,
  };
}
