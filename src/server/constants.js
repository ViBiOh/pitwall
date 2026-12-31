export const BYTES_PER_KIB = 1_024;
export const BYTES_PER_MIB = 1_048_576;
export const MILLIS_PER_SECOND = 1_000;
export const MILLIS_PER_MINUTE = 60_000;
export const MILLIS_PER_DAY = 86_400_000;

export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * BYTES_PER_MIB;
// base64 spells every 3 bytes with 4 characters
export const MAX_IMAGE_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
export const MAX_FILES = 4;
export const MAX_FILE_BYTES = 256 * BYTES_PER_KIB;
export const FILE_EXTENSIONS = ['.json', '.yaml', '.yml', '.toml', '.csv', '.md', '.txt'];
export const FILE_NAME_MAX_CHARS = 255;
export const MAX_CWD_CHARS = 4_096;
export const MAX_PROMPT_CHARS = 200_000;
export const MAX_QUEUED_MESSAGES = 20;
export const MAX_QUEUED_BYTES = 2 * (MAX_IMAGES * MAX_IMAGE_BYTES + MAX_FILES * MAX_FILE_BYTES);
// A control character is escaped to six bytes in JSON, the widest a character gets
const JSON_MAX_BYTES_PER_CHAR = 6;
const JSON_ATTACHMENT_OVERHEAD_BYTES = 128;
const JSON_BODY_OVERHEAD_BYTES = 1_024;
// The largest body that can hold a valid prompt, working directory and every attachment
export const MAX_ATTACHMENT_BODY_BYTES =
  MAX_IMAGES * (MAX_IMAGE_BASE64_CHARS + JSON_ATTACHMENT_OVERHEAD_BYTES) +
  MAX_FILES *
    ((MAX_FILE_BYTES + FILE_NAME_MAX_CHARS) * JSON_MAX_BYTES_PER_CHAR +
      JSON_ATTACHMENT_OVERHEAD_BYTES) +
  (MAX_PROMPT_CHARS + MAX_CWD_CHARS) * JSON_MAX_BYTES_PER_CHAR +
  JSON_BODY_OVERHEAD_BYTES;

export const MAX_BODY_BYTES = BYTES_PER_MIB;
export const MAX_LOGIN_BODY_BYTES = 1_024;
export const MAX_CONCURRENT_LARGE_BODIES = 3;
export const LARGE_BODY_RETRY_SECONDS = 1;
export const ROUTE_TEXT_PARAM_MAX_CHARS = 1_200;
export const HEADERS_TIMEOUT_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 120_000;
// Digits of a decimal integer that a query parameter or a flag may spell
export const INTEGER_RE = /^\d{1,9}$/;
export const PORT_RE = /^\d{1,5}$/;
export const MAX_PORT = 65_535;
/** @param {string} text */
export const isPortText = (text) =>
  PORT_RE.test(text) && Number(text) >= 1 && Number(text) <= MAX_PORT;
export const HTTP_STATUS = Object.freeze({
  OK: 200,
  CREATED: 201,
  ACCEPTED: 202,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  TOO_MANY_REQUESTS: 429,
  INTERNAL: 500,
  SERVICE_UNAVAILABLE: 503,
});
export const DEFAULT_URL_PORT = 33044;
export const LOOPBACK_HOST = '127.0.0.1';
export const PROTOCOL_VERSION = 1;

export const MAX_STREAMS = 8;
export const HEARTBEAT_MS = 15_000;
export const SSE_RETRY_MS = 2_000;
export const SSE_MAX_BUFFERED = 1_048_576;
export const SSE_DRAIN_TIMEOUT_MS = 30_000;
export const SUMMARY_COALESCE_MS = 100;
export const LAST_EVENT_ID_RE = /^([0-9a-f]{16})-(\d{1,15})$/;

export const MAX_SESSIONS = 16;
export const SHUTDOWN_GRACE_MS = 3_000;
// The host may sign in in the background on the first resume, so the others wait for it to finish
export const RESTORE_SETTLE_MS = 5_000;
export const UNSTARTED_IDLE_MS = 600_000;

export const TOKEN_BYTES = 32;
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const LOGIN_CODE_BYTES = 16;
export const LOGIN_CODE_RE = /^[A-Za-z0-9_-]{22}$/;
export const LOGIN_CODE_TTL_MS = 600_000;
export const MAX_LOGIN_CODES = 20;
export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_FAILURE_WINDOW_MS = 60_000;
// Printed on the last line of the startup banner; scripts/pitwall.sh waits for it
export const LOGIN_LINK_MARKER = 'login link:';
// Starts the banner line that shows the ssh forward; scripts/pitwall.sh relays it
export const FORWARD_LINE_PREFIX = 'laptop ';

export const APP_DIR_NAME = 'pitwall';
export const INSTANCES_DIR_NAME = 'instances';
export const INSTANCE_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
export const LOG_FILE_MAX_BYTES = 2 * BYTES_PER_MIB;
export const LOG_FILE_KEEP = 2;
export const LOG_FILE_RETRY_MS = 1_000;
export const LOG_FILE_RETRY_MAX_MS = 60_000;
export const SMALL_FILE_MAX_BYTES = 65_536;
export const PRIVATE_FILE_MODE = 0o600;
export const PRIVATE_DIR_MODE = 0o700;
export const GROUP_OTHER_ACCESS = 0o077;
export const GROUP_OTHER_WRITE = 0o022;
export const STICKY_BIT = 0o1000;
// Sockets are created without group and other access, before anything can connect
export const SOCKET_UMASK = 0o177;
// sizeof sun_path, which also has to hold the terminating NUL
export const SUN_PATH_BYTES_DARWIN = 104;
export const SUN_PATH_BYTES_OTHER = 108;

export const EVENT_LOG_MAX_EVENTS = 5_000;
export const EVENT_LOG_MAX_BYTES = 8_388_608;
// Evicted event log slots are dropped from the array once there are this many and they are half of it
export const EVENT_LOG_COMPACT_AFTER = 1_024;
export const MAX_STRING = 131_072;
export const TRUNCATION_RESERVE = 64;

export const MAX_RECENT_PROJECTS = 10;
export const PROJECT_SCAN_SESSIONS = 200;
export const MAX_FAVORITES = 20;
export const NAME_MAX_CHARS = 64;
export const HISTORY_MAX_SCAN = 1_000;
export const MAX_TASKS = 50;
export const TASK_TEXT_MAX_CHARS = 500;
export const MAX_MODELS = 32;
export const MODEL_TEXT_MAX_CHARS = 120;
export const MAX_SKILLS = 200;
export const SKILL_TEXT_MAX_CHARS = 300;
export const GIT_BRANCH_MAX_CHARS = 120;
export const GIT_SHORT_SHA_CHARS = 7;
export const GIT_FILE_MAX_BYTES = 4096;
export const MAX_MCP_SERVERS = 100;
export const MCP_NAME_MAX_CHARS = 100;
export const MCP_SOURCE_MAX_CHARS = 32;
export const MCP_ERROR_MAX_CHARS = 300;
export const MCP_RECONNECT_MIN_INTERVAL_MS = 5_000;
export const MCP_ACTION_TIMEOUT_MS = 30_000;
export const MCP_POLL_MS = 5_000;
export const MCP_AUTH_URL_MAX_CHARS = 4_096;
// Claude Code gives up on its callback listener after 5 minutes
export const MCP_AUTH_FLOW_TTL_MS = 300_000;
export const MCP_AUTH_MIN_INTERVAL_MS = 2_000;
export const MCP_AUTH_MAX_ATTEMPTS = 5;
export const MAX_MCP_AUTH_FLOWS = 8;
// Sign in throttle entries kept: several times the flows allowed, so a burst of servers keeps its history
export const MCP_AUTH_THROTTLE_MAX_ENTRIES = 4 * MAX_MCP_AUTH_FLOWS;
// The path a local OAuth callback uses when the sign in URL names none
export const MCP_AUTH_DEFAULT_CALLBACK_PATH = '/callback';
// The raw error is read this far before the scrubbed text is cut to MCP_ERROR_MAX_CHARS, so a secret split by the cut is still seen whole
export const MCP_ERROR_READ_MAX_CHARS = 4 * MCP_ERROR_MAX_CHARS;
// An opener still running after this long counts as having opened the page
export const HOST_BROWSER_SETTLE_MS = 2_000;
export const MAX_CONCURRENT_HISTORY_LOADS = 2;
export const RECENT_PROJECTS_CACHE_MS = 5_000;
export const LOG_REASON_MAX_CHARS = 300;
export const TRACE_MAX_ENTRIES = 500;
export const TRACE_TEXT_MAX_CHARS = 600;
export const RETRY_APPROVAL_TTL_MS = 120_000;
export const PERMISSION_HOOK_TIMEOUT_SECONDS = 3_600;
// The Bash tool of Claude Code has the same default timeout
export const SHELL_TIMEOUT_MS = 120_000;
export const SHELL_KILL_GRACE_MS = 2_000;
// Harness ids live in the live session list and the URL of no route, so they stay short words
export const HARNESS_ID_RE = /^[a-z]{1,16}$/;
// The harness of a new session when neither the request nor --default-harness names one, and the
// one of a live session list entry that names none
export const CLAUDE_HARNESS = 'claude';
export const PI_HARNESS = 'pi';
export const HARNESS_IDS = /** @type {const} */ ([CLAUDE_HARNESS, PI_HARNESS]);
/** @typedef {typeof HARNESS_IDS[number]} HarnessId */
/**
 * @param {unknown} value
 * @returns {HarnessId | undefined}
 */
export const asHarnessId = (value) => HARNESS_IDS.find((harnessId) => harnessId === value);

// pi finishes its pending work once its stdin closes, and is killed if it takes longer
export const PI_EXIT_GRACE_MS = 5_000;
// A select dialog of a pi extension with more options is cancelled, as no card could show them
export const PI_DIALOG_MAX_OPTIONS = 50;
// The longest delay a Node timer takes, AbortSignal.timeout refusing more and any fraction
export const TIMER_MAX_MS = 2 ** 31 - 1;
export const PI_CUSTOM_MESSAGE_MAX_CHARS = 1_000;
// A pi session file is read whole to list and show it, so a larger one is left out
export const PI_SESSION_MAX_BYTES = 64 * 1024 * 1024;
// Renaming a closed pi session starts pi for that one command
export const PI_RENAME_TIMEOUT_MS = 30_000;
export const PI_ARCHIVED_MAX = 10_000;

// A background job that keeps the pipes open must not hold the result once the shell exited
export const SHELL_DRAIN_MS = 250;
// A group whose processes all ended frees its id for reuse, so it is forgotten soon after and a
// session that closes later never signals a stranger
export const SHELL_LEFTOVER_PROBE_MS = 10_000;
// Per stream, head and tail together; well under MAX_STRING so the event log never cuts it again
export const SHELL_OUTPUT_MAX_BYTES = 30_000;
// How far a cut of long output moves back to a line end, so it splits no character or escape
export const SHELL_OUTPUT_CUT_LOOKBACK_BYTES = 1_000;
export const SHELL_NAMES = ['bash', 'zsh', 'sh', 'dash', 'ksh'];
export const DEFAULT_SHELL = '/bin/sh';
export const MAX_DENY_MESSAGE = 2_000;
export const MAX_ANSWER_CHARS = 4_000;
export const MAX_ANSWERS = 4;
export const CLEANUP_MAX_SESSIONS = 1_000;
export const CLEANUP_MAX_IDS = 100;
export const CLEANUP_MAX_SCAN = 10_000;
export const CLEANUP_BATCH_SIZE = 200;
export const CLEANUP_MAX_DAYS = 3_650;
/** @type {import('../protocol.js').ArchivedFilter[]} */
export const ARCHIVED_FILTERS = ['include', 'only', 'exclude'];
export const HISTORY_MAX_MESSAGES = 2_000;
export const HISTORY_MAX_OFFSET = 100_000;
export const HISTORY_MAX_LIMIT = 100;
export const HISTORY_DEFAULT_LIMIT = 50;
export const RECENT_MS = 120_000;
export const UNTITLED_SESSION = 'Untitled';
export const NEW_SESSION_TITLE = 'New session';
export const TITLE_MAX_CHARS = 80;
/** @type {import('../protocol.js').PermissionMode} */
export const DEFAULT_PERMISSION_MODE = 'auto';
// Control, format (bidi overrides, zero width) and line separator characters
export const UNPRINTABLE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
export const UNPRINTABLE_ALL_RE = new RegExp(UNPRINTABLE_RE.source, 'gu');
/** @type {import('../protocol.js').PermissionMode[]} */
export const PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'dontAsk',
  'bypassPermissions',
];
/** @type {import('../protocol.js').EffortLevel[]} */
export const EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** @typedef {Exclude<import('../protocol.js').EffortLevel, 'off' | 'minimal'>} ClaudeEffortLevel */
/** @type {ClaudeEffortLevel[]} */
export const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
/**
 * @param {unknown} value
 * @returns {import('../protocol.js').PermissionMode | undefined}
 */
export const asPermissionMode = (value) => PERMISSION_MODES.find((mode) => mode === value);
/**
 * @param {unknown} value
 * @returns {import('../protocol.js').EffortLevel | undefined}
 */
export const asEffort = (value) => EFFORT_LEVELS.find((level) => level === value);
/**
 * @param {unknown} value
 * @returns {ClaudeEffortLevel | undefined}
 */
export const asClaudeEffort = (value) => CLAUDE_EFFORT_LEVELS.find((level) => level === value);
// Claude Code does not tell an SDK host the level it falls back to, so the server picks one
/** @type {import('../protocol.js').EffortLevel} */
export const DEFAULT_EFFORT = 'medium';
export const SETTING_SOURCES = /** @type {const} */ (['user', 'project', 'local']);
export const WAKE_WORD_MIN_CHARS = 2;
export const WAKE_WORD_MAX_CHARS = 30;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Environment variable names that hold a credential, whose values are never shown. AUTH alone is
// kept (BASIC_AUTH), but an author, an authority and the SSH agent socket path are not credentials
export const SECRET_NAME_RE =
  /^(?!SSH_AUTH_SOCK$).*(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH(?!OR(?!IZ)))/i;
export const SECRET_MIN_CHARS = 8;
// Credentials that have a recognizable shape, whatever variable they came from
export const SECRET_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{10,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
];
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const MAX_ENV_DENY = 100;
export const RANDOM_ID_BYTES = 8;
export const SHORT_ID_CHARS = 8;
export const KEY_PREVIEW_CHARS = 40;
