import { isAbsolute } from 'node:path';
import {
  ARCHIVED_FILTERS,
  BYTES_PER_KIB,
  BYTES_PER_MIB,
  CLEANUP_MAX_DAYS,
  FILE_EXTENSIONS,
  FILE_NAME_MAX_CHARS,
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  HISTORY_MAX_OFFSET,
  INTEGER_RE,
  KEY_PREVIEW_CHARS,
  LOGIN_CODE_RE,
  MAX_ANSWERS,
  MAX_ANSWER_CHARS,
  MAX_CWD_CHARS,
  MAX_DENY_MESSAGE,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_IMAGES,
  MAX_IMAGE_BASE64_CHARS,
  MAX_IMAGE_BYTES,
  MAX_PROMPT_CHARS,
  MCP_AUTH_URL_MAX_CHARS,
  MODEL_TEXT_MAX_CHARS,
  TITLE_MAX_CHARS,
  UNPRINTABLE_RE,
  UUID_RE,
  asEffort,
  asPermissionMode,
} from './constants.js';
import { badRequest, HttpError, payloadTooLarge } from './errors.js';
import {
  decodeCanonicalBase64,
  IMAGE_MEDIA_TYPES,
  isImageMediaType,
  matchesSignature,
} from './images.js';
import { isRecord } from './record.js';
import { textProblem } from './text.js';

/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../protocol.js').DecisionBody} DecisionBody */
/** @typedef {import('../protocol.js').CreateSessionBody} CreateSessionBody */
/** @typedef {import('../protocol.js').SendMessageBody} SendMessageBody */
/** @typedef {import('../protocol.js').SetModeBody} SetModeBody */
/** @typedef {import('../protocol.js').SetModelBody} SetModelBody */
/** @typedef {import('../protocol.js').SetEffortBody} SetEffortBody */
/** @typedef {import('../protocol.js').RenameBody} RenameBody */
/** @typedef {import('../protocol.js').ForkBody} ForkBody */
/** @typedef {import('../protocol.js').ArchiveBody} ArchiveBody */
/** @typedef {import('../protocol.js').LoginBody} LoginBody */
/** @typedef {import('../protocol.js').McpCallbackBody} McpCallbackBody */
/** @typedef {import('../protocol.js').CleanupBody} CleanupBody */
/** @typedef {import('../protocol.js').ImageAttachment} ImageAttachment */
/** @typedef {import('../protocol.js').FileAttachment} FileAttachment */

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {boolean}
 */
function readBoolean(value, field) {
  if (typeof value !== 'boolean') {
    throw badRequest(`"${field}" must be true or false`);
  }
  return value;
}

/**
 * @param {unknown} body
 * @param {string[]} allowed
 * @param {string} [what]
 * @returns {Record<string, unknown>}
 */
function readObject(body, allowed, what = 'Body') {
  if (!isRecord(body)) {
    throw badRequest(`${what} must be a JSON object`);
  }
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw badRequest(`Unknown field "${key.slice(0, KEY_PREVIEW_CHARS)}"`);
    }
  }
  return body;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @param {number} max
 * @param {{allowBlank?: boolean}} [options]
 */
function readText(value, field, max, { allowBlank = false } = {}) {
  const problem = textProblem(value, max, allowBlank);
  if (problem !== null) {
    throw badRequest(`"${field}" ${problem}`);
  }
  return /** @type {string} */ (value);
}

/**
 * @param {unknown} value
 * @returns {import('../protocol.js').EffortLevel}
 */
function readEffort(value) {
  const effort = asEffort(value);
  if (effort === undefined) {
    throw badRequest('"effort" is not a known level');
  }
  return effort;
}

/**
 * @param {unknown} value
 * @param {string} field
 */
function readUuid(value, field) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw badRequest(`"${field}" must be a UUID`);
  }
  return value.toLowerCase();
}

/**
 * @param {unknown} value
 * @param {PermissionMode[]} modes
 * @returns {PermissionMode}
 */
function readMode(value, modes) {
  const mode = asPermissionMode(value);
  if (!mode) {
    throw badRequest('"permissionMode" is not a known mode');
  }
  if (!modes.includes(mode)) {
    throw new HttpError(
      'bypass_disabled',
      'bypassPermissions requires starting the server with --allow-bypass',
    );
  }
  return mode;
}

/**
 * @param {unknown} value
 * @param {string} field
 */
function readCwd(value, field) {
  if (typeof value !== 'string' || !isAbsolute(value) || value.length > MAX_CWD_CHARS) {
    throw badRequest(`"${field}" must be an absolute path of at most ${MAX_CWD_CHARS} characters`);
  }
  return value;
}

/** @param {string[]} items */
const anyOf = (items) => `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;

/** @param {string} label */
const imageTooLarge = (label) =>
  payloadTooLarge(`${label} is larger than ${MAX_IMAGE_BYTES / BYTES_PER_MIB} MiB`);

/**
 * @param {unknown} value
 * @param {number} position
 * @returns {ImageAttachment}
 */
function readImage(value, position) {
  const label = `Image ${position}`;
  const raw = readObject(value, ['mediaType', 'data'], label);
  const { mediaType, data } = raw;
  if (!isImageMediaType(mediaType)) {
    throw badRequest(`${label}: "mediaType" must be ${anyOf(IMAGE_MEDIA_TYPES)}`);
  }
  if (typeof data !== 'string') {
    throw badRequest(`${label}: "data" must be a base64 string`);
  }
  if (data.length > MAX_IMAGE_BASE64_CHARS) {
    throw imageTooLarge(label);
  }
  const bytes = decodeCanonicalBase64(data);
  if (!bytes) {
    throw badRequest(`${label}: "data" must be canonical base64 without a data: prefix`);
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw imageTooLarge(label);
  }
  if (!matchesSignature(mediaType, bytes)) {
    throw badRequest(`${label}: the content is not ${mediaType}`);
  }
  return { mediaType, data };
}

/**
 * @param {unknown} value
 * @returns {ImageAttachment[]}
 */
function readImages(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_IMAGES) {
    throw badRequest(`"images" must be an array of 1 to ${MAX_IMAGES} images`);
  }
  return value.map((item, index) => readImage(item, index + 1));
}

// The name goes in a quoted attribute of the block that frames the file for Claude
const FILE_NAME_FORBIDDEN_RE = /["<>/\\]/;

/**
 * @param {unknown} value
 * @param {number} position
 * @returns {FileAttachment}
 */
function readFile(value, position) {
  const label = `File ${position}`;
  const { name, text } = readObject(value, ['name', 'text'], label);
  if (
    typeof name !== 'string' ||
    name.length > FILE_NAME_MAX_CHARS ||
    UNPRINTABLE_RE.test(name) ||
    FILE_NAME_FORBIDDEN_RE.test(name) ||
    !FILE_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension))
  ) {
    throw badRequest(
      `${label}: "name" must be at most ${FILE_NAME_MAX_CHARS} characters without quotes, angle brackets, slashes or control characters, ending with ${FILE_EXTENSIONS.join(', ')}`,
    );
  }
  if (typeof text !== 'string' || text.includes('\0')) {
    throw badRequest(`${label}: "text" must be text without NUL characters`);
  }
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) {
    throw payloadTooLarge(`${label} is larger than ${MAX_FILE_BYTES / BYTES_PER_KIB} KiB`);
  }
  return { name, text };
}

/**
 * @param {unknown} value
 * @returns {FileAttachment[]}
 */
function readFiles(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_FILES) {
    throw badRequest(`"files" must be an array of 1 to ${MAX_FILES} files`);
  }
  return value.map((item, index) => readFile(item, index + 1));
}

/**
 * A command runs with the text itself, so it cannot be blank and cannot carry attachments.
 * @param {Record<string, unknown>} raw
 * @param {string} textField
 * @returns {boolean}
 */
function readShell(raw, textField) {
  if (raw.shell === undefined) {
    return false;
  }
  const shell = readBoolean(raw.shell, 'shell');
  for (const field of ['images', 'files']) {
    if (shell && raw[field] !== undefined) {
      throw badRequest(`"${field}" cannot be combined with "shell"`);
    }
  }
  if (shell && raw[textField] === undefined) {
    throw badRequest(`"shell" needs a "${textField}"`);
  }
  return shell;
}

/**
 * @param {unknown} value
 * @param {string[]} harnesses ids of the harnesses of this server
 * @returns {string}
 */
function readHarness(value, harnesses) {
  if (typeof value !== 'string' || !harnesses.includes(value)) {
    throw badRequest('"harness" is not a harness of this server');
  }
  return value;
}

/**
 * @param {unknown} body
 * @param {PermissionMode[]} modes
 * @param {string[]} harnesses ids of the harnesses of this server
 * @returns {CreateSessionBody}
 */
export function parseCreateSession(body, modes, harnesses) {
  const raw = readObject(body ?? {}, [
    'harness',
    'permissionMode',
    'resume',
    'prompt',
    'images',
    'files',
    'shell',
    'cwd',
  ]);
  if (raw.resume !== undefined && raw.cwd !== undefined) {
    throw badRequest('"cwd" cannot be combined with "resume": a resumed session keeps its own');
  }
  if (raw.resume !== undefined && raw.harness !== undefined) {
    throw badRequest('"harness" cannot be combined with "resume": a resumed session keeps its own');
  }
  const shell = readShell(raw, 'prompt');
  const images = raw.images === undefined ? [] : readImages(raw.images);
  const files = raw.files === undefined ? [] : readFiles(raw.files);
  const attached = images.length + files.length > 0;
  return {
    ...(raw.harness !== undefined && { harness: readHarness(raw.harness, harnesses) }),
    ...(raw.permissionMode !== undefined && {
      permissionMode: readMode(raw.permissionMode, modes),
    }),
    ...(raw.resume !== undefined && { resume: readUuid(raw.resume, 'resume') }),
    ...(raw.cwd !== undefined && { cwd: readCwd(raw.cwd, 'cwd') }),
    ...(raw.prompt !== undefined && {
      prompt: readText(raw.prompt, 'prompt', MAX_PROMPT_CHARS, { allowBlank: attached }),
    }),
    ...(images.length > 0 && { images }),
    ...(files.length > 0 && { files }),
    ...(shell && { shell: true }),
  };
}

/**
 * @param {unknown} body
 * @returns {SendMessageBody & {images: ImageAttachment[], files: FileAttachment[]}}
 */
export function parseSendMessage(body) {
  const raw = readObject(body, ['text', 'images', 'files', 'shell']);
  const shell = readShell(raw, 'text');
  const images = raw.images === undefined ? [] : readImages(raw.images);
  const files = raw.files === undefined ? [] : readFiles(raw.files);
  return {
    text: readText(raw.text, 'text', MAX_PROMPT_CHARS, {
      allowBlank: images.length + files.length > 0,
    }),
    images,
    files,
    ...(shell && { shell: true }),
  };
}

/**
 * @param {unknown} body
 * @param {PermissionMode[]} modes
 * @returns {SetModeBody}
 */
export function parseSetMode(body, modes) {
  const raw = readObject(body, ['permissionMode']);
  return { permissionMode: readMode(raw.permissionMode, modes) };
}

/**
 * Whether the session offers the model is the session's call.
 * @param {unknown} body
 * @returns {SetModelBody}
 */
export function parseSetModel(body) {
  const raw = readObject(body, ['model']);
  return { model: readText(raw.model, 'model', MODEL_TEXT_MAX_CHARS) };
}

/**
 * Whether the model takes the level is the session's call.
 * @param {unknown} body
 * @returns {SetEffortBody}
 */
export function parseSetEffort(body) {
  const raw = readObject(body, ['effort']);
  return { effort: readEffort(raw.effort) };
}

/**
 * @param {unknown} body
 * @returns {RenameBody}
 */
export function parseRename(body) {
  const raw = readObject(body, ['title']);
  const title = readText(
    typeof raw.title === 'string' ? raw.title.trim() : raw.title,
    'title',
    TITLE_MAX_CHARS,
  );
  if (UNPRINTABLE_RE.test(title)) {
    throw badRequest('"title" must not contain control or format characters');
  }
  return { title };
}

/**
 * @param {unknown} body
 * @returns {ForkBody}
 */
export function parseFork(body) {
  const raw = readObject(body, ['upToMessageId']);
  return { upToMessageId: readUuid(raw.upToMessageId, 'upToMessageId') };
}

/** @param {unknown} body */
export function parseEmpty(body) {
  readObject(body ?? {}, []);
}

/**
 * @param {unknown} body
 * @returns {DecisionBody & {scope: 'once' | 'session'}}
 */
export function parseDecision(body) {
  const raw = readObject(body, ['decision', 'scope', 'message', 'answers']);
  const { decision } = raw;
  if (decision !== 'allow' && decision !== 'deny') {
    throw badRequest('"decision" must be "allow" or "deny"');
  }
  const scope = raw.scope ?? 'once';
  if (scope !== 'once' && scope !== 'session') {
    throw badRequest('"scope" must be "once" or "session"');
  }
  if (raw.scope !== undefined && decision !== 'allow') {
    throw badRequest('"scope" is only allowed with "allow"');
  }
  if (raw.message !== undefined && decision !== 'deny') {
    throw badRequest('"message" is only allowed with "deny"');
  }
  return {
    decision,
    scope,
    ...(raw.message !== undefined && { message: readMessage(raw.message) }),
    ...(raw.answers !== undefined && { answers: readAnswers(raw.answers) }),
  };
}

/** @param {unknown} value */
function readMessage(value) {
  if (typeof value !== 'string' || value.length > MAX_DENY_MESSAGE) {
    throw badRequest(`"message" must be a string of at most ${MAX_DENY_MESSAGE} characters`);
  }
  return value;
}

/** @param {unknown} value */
function readAnswers(value) {
  if (!isRecord(value)) {
    throw badRequest('"answers" must be an object');
  }
  const entries = Object.entries(value);
  if (entries.length < 1 || entries.length > MAX_ANSWERS) {
    throw badRequest(`"answers" must have 1 to ${MAX_ANSWERS} entries`);
  }
  return Object.fromEntries(
    entries.map(([question, answer]) => [
      readText(question, 'answers', MAX_ANSWER_CHARS),
      readText(answer, 'answers', MAX_ANSWER_CHARS),
    ]),
  );
}

/**
 * @param {URLSearchParams} params
 * @param {string[]} allowed
 */
function assertKnownParams(params, allowed) {
  for (const key of params.keys()) {
    if (!allowed.includes(key)) {
      throw badRequest(`Unknown parameter "${key.slice(0, KEY_PREVIEW_CHARS)}"`);
    }
  }
}

/**
 * @param {URLSearchParams} params
 * @param {string} name
 * @param {{min: number, max: number, fallback: number}} range
 */
function readInteger(params, name, { min, max, fallback }) {
  const raw = params.get(name);
  if (raw === null) {
    return fallback;
  }
  const value = Number(raw);
  if (!INTEGER_RE.test(raw) || value < min || value > max) {
    throw badRequest(`"${name}" must be an integer from ${min} to ${max}`);
  }
  return value;
}

/** @param {URLSearchParams} params */
export function parseHistoryQuery(params) {
  assertKnownParams(params, ['offset', 'limit', 'cwd', 'archived']);
  const cwd = params.get('cwd');
  const archived = params.get('archived') ?? 'exclude';
  const filter = ARCHIVED_FILTERS.find((candidate) => candidate === archived);
  if (!filter) {
    throw badRequest(`"archived" must be ${ARCHIVED_FILTERS.join(', ')}`);
  }
  return {
    archived: filter,
    offset: readInteger(params, 'offset', { min: 0, max: HISTORY_MAX_OFFSET, fallback: 0 }),
    limit: readInteger(params, 'limit', {
      min: 1,
      max: HISTORY_MAX_LIMIT,
      fallback: HISTORY_DEFAULT_LIMIT,
    }),
    ...(cwd !== null && { cwd: readCwd(cwd, 'cwd') }),
  };
}

/**
 * @param {unknown} body
 * @returns {ArchiveBody}
 */
export function parseArchive(body) {
  const raw = readObject(body, ['archived', 'force']);
  const archived = readBoolean(raw.archived, 'archived');
  return {
    archived,
    ...(raw.force !== undefined && { force: readBoolean(raw.force, 'force') }),
  };
}

/**
 * @param {URLSearchParams} params
 * @param {string} name the only parameter allowed, which is true or absent
 * @returns {boolean}
 */
function readFlagQuery(params, name) {
  assertKnownParams(params, [name]);
  const value = params.get(name);
  if (value !== null && value !== 'true') {
    throw badRequest(`"${name}" must be true`);
  }
  return value !== null;
}

/** @param {URLSearchParams} params */
export const parseForceQuery = (params) => readFlagQuery(params, 'force');

/** @param {URLSearchParams} params */
export const parseCloseQuery = (params) => readFlagQuery(params, 'unstarted');

/**
 * @param {unknown} body
 * @returns {LoginBody}
 */
export function parseLogin(body) {
  const raw = readObject(body, ['code']);
  if (typeof raw.code !== 'string' || !LOGIN_CODE_RE.test(raw.code)) {
    throw badRequest('"code" must be a login code');
  }
  return { code: raw.code };
}

/**
 * @param {unknown} body
 * @returns {{enabled: boolean}}
 */
export function parseEnabled(body) {
  const raw = readObject(body, ['enabled']);
  return { enabled: readBoolean(raw.enabled, 'enabled') };
}

/**
 * @param {unknown} body
 * @returns {McpCallbackBody}
 */
export function parseCallback(body) {
  const raw = readObject(body, ['url']);
  return { url: readText(raw.url, 'url', MCP_AUTH_URL_MAX_CHARS) };
}

/**
 * @param {unknown} body
 * @returns {CleanupBody}
 */
export function parseCleanup(body) {
  const raw = readObject(body, ['action', 'cwd', 'olderThanDays', 'includeArchived', 'dryRun']);
  const { action } = raw;
  const days = raw.olderThanDays;
  if (action !== 'archive' && action !== 'delete') {
    throw badRequest('"action" must be "archive" or "delete"');
  }
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > CLEANUP_MAX_DAYS) {
    throw badRequest(`"olderThanDays" must be an integer from 0 to ${CLEANUP_MAX_DAYS}`);
  }
  return {
    action,
    olderThanDays: days,
    ...(raw.cwd !== undefined && { cwd: readCwd(raw.cwd, 'cwd') }),
    ...(raw.includeArchived !== undefined && {
      includeArchived: readBoolean(raw.includeArchived, 'includeArchived'),
    }),
    ...(raw.dryRun !== undefined && { dryRun: readBoolean(raw.dryRun, 'dryRun') }),
  };
}

/**
 * @param {URLSearchParams} params
 * @returns {{sessionId: string | null, trace: boolean}}
 */
export function parseStreamQuery(params) {
  assertKnownParams(params, ['session', 'trace']);
  const session = params.get('session');
  const trace = params.get('trace');
  if (trace !== null && trace !== '1') {
    throw badRequest('"trace" must be 1');
  }
  if (trace !== null && session === null) {
    throw badRequest('"trace" needs a "session"');
  }
  return {
    sessionId: session === null ? null : readUuid(session, 'session'),
    trace: trace !== null,
  };
}
