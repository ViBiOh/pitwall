import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CLEANUP_MAX_DAYS,
  FILE_NAME_MAX_CHARS,
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  HISTORY_MAX_OFFSET,
  MAX_ANSWER_CHARS,
  MAX_ANSWERS,
  MAX_CWD_CHARS,
  MAX_DENY_MESSAGE,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_IMAGE_BASE64_CHARS,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_PROMPT_CHARS,
  MCP_AUTH_URL_MAX_CHARS,
  PERMISSION_MODES,
} from '../../src/server/constants.js';
import { HttpError } from '../../src/server/errors.js';
import {
  parseArchive,
  parseCallback,
  parseCleanup,
  parseCloseQuery,
  parseCreateSession,
  parseDecision,
  parseEmpty,
  parseEnabled,
  parseForceQuery,
  parseHistoryQuery,
  parseLogin,
  parseSendMessage,
  parseSetEffort,
  parseSetMode,
  parseStreamQuery,
} from '../../src/server/validate.js';
import { attachment, imageBytes } from '../helpers/images.js';

const UUID = '0b7e1c2a-4d5e-4f60-8a71-92b3c4d5e6f7';
const CODE = 'abcdefghijklmnopqrstuv';
const config = { name: 'config.json', text: '{"a": 1}' };

const MODES = /** @type {import('../../src/protocol.js').PermissionMode[]} */ (
  PERMISSION_MODES.filter((mode) => mode !== 'bypassPermissions')
);
const HARNESSES = ['claude', 'pi'];

/**
 * @param {number} status
 * @param {string} code
 */
const httpError = (status, code) => (/** @type {unknown} */ err) => {
  assert.ok(err instanceof HttpError, String(err));
  assert.equal(err.status, status, err.message);
  assert.equal(err.code, code, err.message);
  return true;
};

const BAD = httpError(400, 'bad_request');
const BYPASS_DISABLED = httpError(403, 'bypass_disabled');
const TOO_LARGE = httpError(413, 'payload_too_large');

/** @param {string} query */
const params = (query) => new URLSearchParams(query);

/**
 * @param {(input: any) => unknown} parse
 * @param {Record<string, {input: any, expected?: unknown, error?: (err: unknown) => boolean}>} cases
 */
function check(parse, cases) {
  for (const [name, { input, expected, error }] of Object.entries(cases)) {
    if (error) {
      assert.throws(() => parse(input), error, name);
    } else {
      assert.deepEqual(parse(input), expected, name);
    }
  }
}

test('create session: accepted bodies', () => {
  check((body) => parseCreateSession(body, MODES, HARNESSES), {
    undefined: { input: undefined, expected: {} },
    null: { input: null, expected: {} },
    empty: { input: {}, expected: {} },
    'a prompt': { input: { prompt: 'hi' }, expected: { prompt: 'hi' } },
    'a prompt at the limit': {
      input: { prompt: 'p'.repeat(MAX_PROMPT_CHARS) },
      expected: { prompt: 'p'.repeat(MAX_PROMPT_CHARS) },
    },
    'a mode': { input: { permissionMode: 'plan' }, expected: { permissionMode: 'plan' } },
    'a harness': { input: { harness: 'pi' }, expected: { harness: 'pi' } },
    'a harness with a cwd': {
      input: { harness: 'pi', cwd: '/work' },
      expected: { harness: 'pi', cwd: '/work' },
    },
    'a resume id in upper case': {
      input: { resume: UUID.toUpperCase() },
      expected: { resume: UUID },
    },
    'an absolute cwd': { input: { cwd: '/work/project' }, expected: { cwd: '/work/project' } },
    'a cwd at the limit': {
      input: { cwd: `/${'c'.repeat(MAX_CWD_CHARS - 1)}` },
      expected: { cwd: `/${'c'.repeat(MAX_CWD_CHARS - 1)}` },
    },
    'a resume with a prompt': {
      input: { resume: UUID, prompt: 'continue' },
      expected: { resume: UUID, prompt: 'continue' },
    },
    'a blank prompt with an image': {
      input: { prompt: '  ', images: [attachment()] },
      expected: { prompt: '  ', images: [attachment()] },
    },
    'an image without a prompt': {
      input: { images: [attachment('image/jpeg')] },
      expected: { images: [attachment('image/jpeg')] },
    },
    'a file without a prompt': { input: { files: [config] }, expected: { files: [config] } },
    'a blank prompt with images and files': {
      input: { prompt: ' ', images: [attachment()], files: [config] },
      expected: { prompt: ' ', images: [attachment()], files: [config] },
    },
    'the most images': {
      input: { images: Array.from({ length: MAX_IMAGES }, () => attachment()) },
      expected: { images: Array.from({ length: MAX_IMAGES }, () => attachment()) },
    },
  });
});

test('create session: refused bodies', () => {
  check((body) => parseCreateSession(body, MODES, HARNESSES), {
    'an array': { input: [], error: BAD },
    'a string': { input: 'hi', error: BAD },
    'a number': { input: 5, error: BAD },
    'an unknown field': { input: { prompt: 'hi', other: 1 }, error: BAD },
    'an unknown harness': { input: { harness: 'codex' }, error: BAD },
    'a harness that is not text': { input: { harness: 1 }, error: BAD },
    'a harness with a resume': { input: { harness: 'claude', resume: UUID }, error: BAD },
    'a prototype field': { input: JSON.parse('{"__proto__": {"x": 1}}'), error: BAD },
    'a blank prompt': { input: { prompt: '   ' }, error: BAD },
    'an empty prompt': { input: { prompt: '' }, error: BAD },
    'a prompt that is not text': { input: { prompt: 5 }, error: BAD },
    'a prompt past the limit': { input: { prompt: 'p'.repeat(MAX_PROMPT_CHARS + 1) }, error: BAD },
    'an unknown mode': { input: { permissionMode: 'yolo' }, error: BAD },
    'a mode that is not text': { input: { permissionMode: 5 }, error: BAD },
    'bypass without the option': {
      input: { permissionMode: 'bypassPermissions' },
      error: BYPASS_DISABLED,
    },
    'a resume that is not a UUID': { input: { resume: 'abc' }, error: BAD },
    'a resume that is not text': { input: { resume: 5 }, error: BAD },
    'a resume with a cwd': { input: { resume: UUID, cwd: '/work' }, error: BAD },
    'a relative cwd': { input: { cwd: 'work' }, error: BAD },
    'a cwd that is not text': { input: { cwd: 5 }, error: BAD },
    'a cwd past the limit': { input: { cwd: `/${'c'.repeat(MAX_CWD_CHARS)}` }, error: BAD },
    'images that are not a list': { input: { images: attachment() }, error: BAD },
    'an empty list of images': { input: { images: [] }, error: BAD },
    'an empty list of files': { input: { files: [] }, error: BAD },
    'too many images': {
      input: { images: Array.from({ length: MAX_IMAGES + 1 }, () => attachment()) },
      error: BAD,
    },
    'a model, picked once the session runs': { input: { model: 'sonnet' }, error: BAD },
    'an effort, picked once the session runs': { input: { effort: 'high' }, error: BAD },
  });
});

test('create session: bypass is accepted when the mode list has it', () => {
  const modes = PERMISSION_MODES.slice();
  assert.deepEqual(parseCreateSession({ permissionMode: 'bypassPermissions' }, modes, HARNESSES), {
    permissionMode: 'bypassPermissions',
  });
});

test('images: each one is checked for type, encoding, size and content', () => {
  const huge = Buffer.concat([
    imageBytes('image/png', 0),
    Buffer.alloc(MAX_IMAGE_BYTES + 1 - imageBytes('image/png', 0).length),
  ]);
  const png = attachment().data;
  const padded = imageBytes('image/png', 0).toString('base64');
  const plus = Buffer.concat([imageBytes('image/png', 1), Buffer.from([0xfb, 0xef, 0xbe])]);
  const urlSafe = plus.toString('base64').replaceAll('+', '-');
  assert.ok(padded.endsWith('='));
  assert.notEqual(urlSafe, plus.toString('base64'));
  const parse = (/** @type {unknown} */ image) => parseSendMessage({ text: 'x', images: [image] });
  check(parse, {
    'a png': {
      input: attachment('image/png'),
      expected: { text: 'x', images: [attachment()], files: [] },
    },
    'a jpeg': {
      input: attachment('image/jpeg'),
      expected: { text: 'x', images: [attachment('image/jpeg')], files: [] },
    },
    'a gif': {
      input: attachment('image/gif'),
      expected: { text: 'x', images: [attachment('image/gif')], files: [] },
    },
    'a webp': {
      input: attachment('image/webp'),
      expected: { text: 'x', images: [attachment('image/webp')], files: [] },
    },
    'an svg': { input: { mediaType: 'image/svg+xml', data: png }, error: BAD },
    'a media type that is not text': { input: { mediaType: 5, data: png }, error: BAD },
    'a missing media type': { input: { data: png }, error: BAD },
    'a media type from the prototype': { input: { mediaType: 'toString', data: png }, error: BAD },
    'data that is not text': { input: { mediaType: 'image/png', data: 5 }, error: BAD },
    'missing data': { input: { mediaType: 'image/png' }, error: BAD },
    'a data URL': {
      input: { mediaType: 'image/png', data: `data:image/png;base64,${png}` },
      error: BAD,
    },
    'line breaks in the data': {
      input: { mediaType: 'image/png', data: `${png.slice(0, 8)}\n${png.slice(8)}` },
      error: BAD,
    },
    'spaces in the data': {
      input: { mediaType: 'image/png', data: `${png.slice(0, 8)} ${png.slice(8)}` },
      error: BAD,
    },
    'the URL safe alphabet': {
      input: { mediaType: 'image/png', data: urlSafe },
      error: BAD,
    },
    'padding that was cut off': {
      input: { mediaType: 'image/png', data: padded.replace(/=+$/, '') },
      error: BAD,
    },
    'text that is not base64': { input: { mediaType: 'image/png', data: '%%%%' }, error: BAD },
    'a png that is really a gif': {
      input: { mediaType: 'image/png', data: attachment('image/gif').data },
      error: BAD,
    },
    'a gif that is really a png': {
      input: { mediaType: 'image/gif', data: attachment('image/png').data },
      error: BAD,
    },
    'a file that is too short for its signature': {
      input: { mediaType: 'image/webp', data: Buffer.from('RIFF').toString('base64') },
      error: BAD,
    },
    'an extra field': { input: { ...attachment(), name: 'x.png' }, error: BAD },
    'an image that is not an object': { input: 'image', error: BAD },
    'an image that is null': { input: null, error: BAD },
    'base64 longer than the limit': {
      input: { mediaType: 'image/png', data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 4) },
      error: TOO_LARGE,
    },
    'base64 longer than the limit by one character': {
      input: { mediaType: 'image/png', data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 1) },
      error: TOO_LARGE,
    },
    'bytes past the limit that fit the character count': {
      input: { mediaType: 'image/png', data: huge.toString('base64') },
      error: TOO_LARGE,
    },
  });
});

test('images: a size just under the limit is accepted', () => {
  const signature = imageBytes('image/png', 0);
  const limit = Buffer.concat([signature, Buffer.alloc(MAX_IMAGE_BYTES - signature.length)]);
  const image = { mediaType: /** @type {const} */ ('image/png'), data: limit.toString('base64') };
  assert.ok(image.data.length <= MAX_IMAGE_BASE64_CHARS);
  assert.deepEqual(parseSendMessage({ text: 'x', images: [image] }).images, [image]);
});

test('images: the number of the image is named in the error', () => {
  assert.throws(
    () =>
      parseSendMessage({
        text: 'x',
        images: [
          attachment(),
          { mediaType: 'image/png', data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 4) },
        ],
      }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.code, 'payload_too_large');
      assert.match(err.message, /^Image 2 is larger than 5 MiB$/);
      return true;
    },
  );
});

test('send message', () => {
  check(parseSendMessage, {
    'a text': { input: { text: 'hello' }, expected: { text: 'hello', images: [], files: [] } },
    'a text at the limit': {
      input: { text: 't'.repeat(MAX_PROMPT_CHARS) },
      expected: { text: 't'.repeat(MAX_PROMPT_CHARS), images: [], files: [] },
    },
    'a blank text with an image': {
      input: { text: '', images: [attachment()] },
      expected: { text: '', images: [attachment()], files: [] },
    },
    'no body': { input: undefined, error: BAD },
    'no text': { input: {}, error: BAD },
    'a blank text': { input: { text: '  \n' }, error: BAD },
    'a text that is not text': { input: { text: ['a'] }, error: BAD },
    'a text past the limit': { input: { text: 't'.repeat(MAX_PROMPT_CHARS + 1) }, error: BAD },
    'an empty list of images': { input: { text: 'x', images: [] }, error: BAD },
    'an unknown field': { input: { text: 'x', mode: 'plan' }, error: BAD },
    'a blank text with a file': {
      input: { text: ' ', files: [config] },
      expected: { text: ' ', images: [], files: [config] },
    },
    'an empty list of files': { input: { text: 'x', files: [] }, error: BAD },
    'files that are not a list': { input: { text: 'x', files: config }, error: BAD },
    'too many files': {
      input: { text: 'x', files: Array.from({ length: MAX_FILES + 1 }, () => config) },
      error: BAD,
    },
  });
});

test('files: each one is checked for name, text and size', () => {
  const parse = (/** @type {unknown} */ file) => parseSendMessage({ text: 'x', files: [file] });
  const accepted = (/** @type {{name: string, text: string}} */ file) => ({
    input: file,
    expected: { text: 'x', images: [], files: [file] },
  });
  check(parse, {
    'a json file': accepted(config),
    'a yaml file': accepted({ name: 'ci.yaml', text: 'on: push\n' }),
    'a toml file': accepted({ name: 'Cargo.toml', text: '[package]\n' }),
    'a csv file': accepted({ name: 'data.csv', text: 'a,b\n1,2\n' }),
    'a markdown file': accepted({ name: 'README.md', text: '# Title\n' }),
    'a text file': accepted({ name: 'notes.txt', text: 'hello' }),
    'an upper case extension': accepted({ name: 'CI.YML', text: '' }),
    'a file at the size limit': accepted({ name: 'a.json', text: 'a'.repeat(MAX_FILE_BYTES) }),
    'a name at the limit': accepted({
      name: `${'n'.repeat(FILE_NAME_MAX_CHARS - 5)}.json`,
      text: '{}',
    }),
    'another extension': { input: { name: 'notes.pdf', text: 'x' }, error: BAD },
    'no extension': { input: { name: 'json', text: 'x' }, error: BAD },
    'a name past the limit': {
      input: { name: `${'n'.repeat(FILE_NAME_MAX_CHARS - 4)}.json`, text: '{}' },
      error: BAD,
    },
    'a quote in the name': { input: { name: 'a".json', text: '{}' }, error: BAD },
    'an angle bracket in the name': { input: { name: 'a>.json', text: '{}' }, error: BAD },
    'a path': { input: { name: 'dir/a.json', text: '{}' }, error: BAD },
    'a newline in the name': { input: { name: 'a\n.json', text: '{}' }, error: BAD },
    'a name that is not text': { input: { name: 5, text: '{}' }, error: BAD },
    'text that is not text': { input: { name: 'a.json', text: 5 }, error: BAD },
    'a NUL in the text': { input: { name: 'a.json', text: 'a\0b' }, error: BAD },
    'an unknown field': { input: { ...config, mediaType: 'text/plain' }, error: BAD },
    'a file past the size limit': {
      input: { name: 'a.json', text: 'é'.repeat(MAX_FILE_BYTES / 2 + 1) },
      error: httpError(413, 'payload_too_large'),
    },
  });
});

test('the shell flag needs a command and no images', () => {
  check(parseSendMessage, {
    'a command': {
      input: { text: 'ls -la', shell: true },
      expected: { text: 'ls -la', images: [], files: [], shell: true },
    },
    'false is a plain message': {
      input: { text: '!ls', shell: false },
      expected: { text: '!ls', images: [], files: [] },
    },
    'false with an image': {
      input: { text: '', images: [attachment()], shell: false },
      expected: { text: '', images: [attachment()], files: [] },
    },
    'a blank command': { input: { text: '   ', shell: true }, error: BAD },
    'an empty command': { input: { text: '', shell: true }, error: BAD },
    'no command': { input: { shell: true }, error: BAD },
    'a command with an image': {
      input: { text: 'ls', images: [attachment()], shell: true },
      error: BAD,
    },
    'a command with a file': { input: { text: 'ls', files: [config], shell: true }, error: BAD },
    'a flag that is not a boolean': { input: { text: 'ls', shell: 'yes' }, error: BAD },
    'a flag of 1': { input: { text: 'ls', shell: 1 }, error: BAD },
  });
  check((body) => parseCreateSession(body, MODES, HARNESSES), {
    'a first command': {
      input: { prompt: 'make test', shell: true },
      expected: { prompt: 'make test', shell: true },
    },
    'a first command on resume': {
      input: { resume: UUID, prompt: 'git log -1', shell: true },
      expected: { resume: UUID, prompt: 'git log -1', shell: true },
    },
    'false is a plain prompt': {
      input: { prompt: 'hi', shell: false },
      expected: { prompt: 'hi' },
    },
    'no prompt': { input: { shell: true }, error: BAD },
    'a blank prompt': { input: { prompt: ' ', shell: true }, error: BAD },
    'an image': { input: { prompt: 'ls', images: [attachment()], shell: true }, error: BAD },
    'a file': { input: { prompt: 'ls', files: [config], shell: true }, error: BAD },
    'a flag that is not a boolean': { input: { prompt: 'ls', shell: 'true' }, error: BAD },
  });
});

test('set mode', () => {
  check((body) => parseSetMode(body, MODES), {
    'a known mode': {
      input: { permissionMode: 'acceptEdits' },
      expected: { permissionMode: 'acceptEdits' },
    },
    'no body': { input: undefined, error: BAD },
    'no mode': { input: {}, error: BAD },
    'an unknown mode': { input: { permissionMode: 'nope' }, error: BAD },
    'an unknown field': { input: { permissionMode: 'plan', other: 1 }, error: BAD },
    'bypass without the option': {
      input: { permissionMode: 'bypassPermissions' },
      error: BYPASS_DISABLED,
    },
  });
});

test('set effort', () => {
  check(parseSetEffort, {
    'a known level': { input: { effort: 'xhigh' }, expected: { effort: 'xhigh' } },
    'no level': { input: { effort: null }, error: BAD },
    'no body': { input: undefined, error: BAD },
    'no field': { input: {}, error: BAD },
    'an unknown level': { input: { effort: 'turbo' }, error: BAD },
    'a level of another case': { input: { effort: 'High' }, error: BAD },
    'an unknown field': { input: { effort: 'low', other: 1 }, error: BAD },
  });
});

test('empty bodies', () => {
  assert.equal(parseEmpty(undefined), undefined);
  assert.equal(parseEmpty(null), undefined);
  assert.equal(parseEmpty({}), undefined);
  check(parseEmpty, {
    'a field': { input: { force: true }, error: BAD },
    'an array': { input: [], error: BAD },
    'a string': { input: 'x', error: BAD },
  });
});

test('decisions: allow and deny, with scope, message and answers', () => {
  const answers = Object.fromEntries(
    Array.from({ length: MAX_ANSWERS }, (_item, i) => [`question ${i}`, `answer ${i}`]),
  );
  check(parseDecision, {
    allow: { input: { decision: 'allow' }, expected: { decision: 'allow', scope: 'once' } },
    'allow for once': {
      input: { decision: 'allow', scope: 'once' },
      expected: { decision: 'allow', scope: 'once' },
    },
    'allow for the session': {
      input: { decision: 'allow', scope: 'session' },
      expected: { decision: 'allow', scope: 'session' },
    },
    deny: { input: { decision: 'deny' }, expected: { decision: 'deny', scope: 'once' } },
    'deny with a message': {
      input: { decision: 'deny', message: 'no' },
      expected: { decision: 'deny', scope: 'once', message: 'no' },
    },
    'deny with an empty message': {
      input: { decision: 'deny', message: '' },
      expected: { decision: 'deny', scope: 'once', message: '' },
    },
    'deny with a message at the limit': {
      input: { decision: 'deny', message: 'm'.repeat(MAX_DENY_MESSAGE) },
      expected: { decision: 'deny', scope: 'once', message: 'm'.repeat(MAX_DENY_MESSAGE) },
    },
    'allow with the most answers': {
      input: { decision: 'allow', answers },
      expected: { decision: 'allow', scope: 'once', answers },
    },
    'an answer at the limit': {
      input: { decision: 'allow', answers: { q: 'a'.repeat(MAX_ANSWER_CHARS) } },
      expected: {
        decision: 'allow',
        scope: 'once',
        answers: { q: 'a'.repeat(MAX_ANSWER_CHARS) },
      },
    },
  });
});

test('decisions: refused bodies', () => {
  const tooMany = Object.fromEntries(
    Array.from({ length: MAX_ANSWERS + 1 }, (_item, i) => [`q${i}`, 'a']),
  );
  check(parseDecision, {
    'no body': { input: undefined, error: BAD },
    'no decision': { input: {}, error: BAD },
    'an unknown decision': { input: { decision: 'maybe' }, error: BAD },
    'a decision in another case': { input: { decision: 'Allow' }, error: BAD },
    'an unknown field': { input: { decision: 'allow', other: 1 }, error: BAD },
    'an unknown scope': { input: { decision: 'allow', scope: 'forever' }, error: BAD },
    'a scope that is not text': { input: { decision: 'allow', scope: 1 }, error: BAD },
    'a scope with deny': { input: { decision: 'deny', scope: 'once' }, error: BAD },
    'a message with allow': { input: { decision: 'allow', message: 'x' }, error: BAD },
    'a message that is not text': { input: { decision: 'deny', message: 5 }, error: BAD },
    'a message past the limit': {
      input: { decision: 'deny', message: 'm'.repeat(MAX_DENY_MESSAGE + 1) },
      error: BAD,
    },
    'answers that are a list': { input: { decision: 'allow', answers: ['a'] }, error: BAD },
    'answers that are text': { input: { decision: 'allow', answers: 'a' }, error: BAD },
    'no answers in an object': { input: { decision: 'allow', answers: {} }, error: BAD },
    'more answers than the limit': { input: { decision: 'allow', answers: tooMany }, error: BAD },
    'an answer key past the limit': {
      input: { decision: 'allow', answers: { ['q'.repeat(MAX_ANSWER_CHARS + 1)]: 'a' } },
      error: BAD,
    },
    'a blank answer key': { input: { decision: 'allow', answers: { ' ': 'a' } }, error: BAD },
    'a blank answer': { input: { decision: 'allow', answers: { q: ' ' } }, error: BAD },
    'an answer that is not text': { input: { decision: 'allow', answers: { q: 1 } }, error: BAD },
    'an answer past the limit': {
      input: { decision: 'allow', answers: { q: 'a'.repeat(MAX_ANSWER_CHARS + 1) } },
      error: BAD,
    },
  });
});

test('history query: defaults and bounds', () => {
  const defaults = { archived: 'exclude', offset: 0, limit: HISTORY_DEFAULT_LIMIT };
  check((query) => parseHistoryQuery(params(query)), {
    'no parameters': { input: '', expected: defaults },
    'an offset': { input: 'offset=10', expected: { ...defaults, offset: 10 } },
    'the largest offset': {
      input: `offset=${HISTORY_MAX_OFFSET}`,
      expected: { ...defaults, offset: HISTORY_MAX_OFFSET },
    },
    'a limit': { input: 'limit=5', expected: { ...defaults, limit: 5 } },
    'the smallest limit': { input: 'limit=1', expected: { ...defaults, limit: 1 } },
    'the largest limit': {
      input: `limit=${HISTORY_MAX_LIMIT}`,
      expected: { ...defaults, limit: HISTORY_MAX_LIMIT },
    },
    'leading zeros': { input: 'offset=000000007', expected: { ...defaults, offset: 7 } },
    'each archived filter include': {
      input: 'archived=include',
      expected: { ...defaults, archived: 'include' },
    },
    'each archived filter only': {
      input: 'archived=only',
      expected: { ...defaults, archived: 'only' },
    },
    'a cwd': { input: 'cwd=%2Fwork%2Fproject', expected: { ...defaults, cwd: '/work/project' } },
    'the first of two limits': { input: 'limit=3&limit=4', expected: { ...defaults, limit: 3 } },
  });
});

test('history query: integers must be plain digits within the range', () => {
  const refusals = {
    'an offset past the limit': `offset=${HISTORY_MAX_OFFSET + 1}`,
    'a negative offset': 'offset=-1',
    'a limit of zero': 'limit=0',
    'a limit past the maximum': `limit=${HISTORY_MAX_LIMIT + 1}`,
    'a plus sign': 'limit=%2B5',
    'a fraction': 'limit=1.5',
    'an exponent': 'limit=1e1',
    'a hexadecimal number': 'limit=0x10',
    'a leading space': 'limit=%205',
    'a trailing space': 'limit=5%20',
    text: 'limit=five',
    'an empty value': 'limit=',
    'an empty offset': 'offset=',
    'ten digits': 'offset=1234567890',
    'ten zeros': 'offset=0000000000',
    'Arabic digits': 'limit=%D9%A5',
    infinity: 'limit=Infinity',
    'a repeated sign': 'offset=--1',
  };
  for (const [name, query] of Object.entries(refusals)) {
    assert.throws(() => parseHistoryQuery(params(query)), BAD, name);
  }
});

test('history query: filters, paths and unknown parameters', () => {
  const refusals = {
    'an unknown archived filter': 'archived=all',
    'an archived filter in another case': 'archived=ONLY',
    'an empty archived filter': 'archived=',
    'a relative cwd': 'cwd=work',
    'an empty cwd': 'cwd=',
    'a cwd past the limit': `cwd=%2F${'c'.repeat(MAX_CWD_CHARS)}`,
    'an unknown parameter': 'sort=asc',
    'a parameter of the stream': 'session=x',
  };
  for (const [name, query] of Object.entries(refusals)) {
    assert.throws(() => parseHistoryQuery(params(query)), BAD, name);
  }
});

test('archive body', () => {
  check(parseArchive, {
    archive: { input: { archived: true }, expected: { archived: true } },
    unarchive: { input: { archived: false }, expected: { archived: false } },
    'force true': {
      input: { archived: true, force: true },
      expected: { archived: true, force: true },
    },
    'force false': {
      input: { archived: true, force: false },
      expected: { archived: true, force: false },
    },
    'no body': { input: undefined, error: BAD },
    'no archived': { input: { force: true }, error: BAD },
    'archived as text': { input: { archived: 'true' }, error: BAD },
    'archived as a number': { input: { archived: 1 }, error: BAD },
    'archived as null': { input: { archived: null }, error: BAD },
    'force as text': { input: { archived: true, force: 'true' }, error: BAD },
    'force as a number': { input: { archived: true, force: 1 }, error: BAD },
    'force as null': { input: { archived: true, force: null }, error: BAD },
    'an unknown field': { input: { archived: true, other: 1 }, error: BAD },
  });
});

test('force query', () => {
  check((query) => parseForceQuery(params(query)), {
    'no parameters': { input: '', expected: false },
    'force true': { input: 'force=true', expected: true },
    'force true twice': { input: 'force=true&force=true', expected: true },
    'force false': { input: 'force=false', error: BAD },
    'force 1': { input: 'force=1', error: BAD },
    'force in upper case': { input: 'force=TRUE', error: BAD },
    'force empty': { input: 'force=', error: BAD },
    'force with a bare key': { input: 'force', error: BAD },
    'force true and false': { input: 'force=false&force=true', error: BAD },
    'an unknown parameter': { input: 'force=true&other=1', error: BAD },
    'only an unknown parameter': { input: 'other=1', error: BAD },
  });
});

test('close query', () => {
  check((query) => parseCloseQuery(params(query)), {
    'no parameters': { input: '', expected: false },
    'unstarted true': { input: 'unstarted=true', expected: true },
    'unstarted false': { input: 'unstarted=false', error: BAD },
    'force, which only a past session takes': { input: 'force=true', error: BAD },
  });
});

test('enabled body', () => {
  check(parseEnabled, {
    enable: { input: { enabled: true }, expected: { enabled: true } },
    disable: { input: { enabled: false }, expected: { enabled: false } },
    'no body': { input: undefined, error: BAD },
    'no value': { input: {}, error: BAD },
    text: { input: { enabled: 'true' }, error: BAD },
    'a number': { input: { enabled: 1 }, error: BAD },
    null: { input: { enabled: null }, error: BAD },
    'an unknown field': { input: { enabled: true, other: 1 }, error: BAD },
  });
});

test('callback body', () => {
  const url = 'http://localhost:51234/callback?code=abc&state=xyz';
  check(parseCallback, {
    'an address': { input: { url }, expected: { url } },
    'an address with surrounding spaces is kept as given': {
      input: { url: ` ${url} ` },
      expected: { url: ` ${url} ` },
    },
    'an address at the limit': {
      input: { url: 'u'.repeat(MCP_AUTH_URL_MAX_CHARS) },
      expected: { url: 'u'.repeat(MCP_AUTH_URL_MAX_CHARS) },
    },
    'no body': { input: undefined, error: BAD },
    'no address': { input: {}, error: BAD },
    'a blank address': { input: { url: '   ' }, error: BAD },
    'an empty address': { input: { url: '' }, error: BAD },
    'an address that is not text': { input: { url: 5 }, error: BAD },
    'an address past the limit': {
      input: { url: 'u'.repeat(MCP_AUTH_URL_MAX_CHARS + 1) },
      error: BAD,
    },
    'an unknown field': { input: { url, other: 1 }, error: BAD },
  });
});

test('login body', () => {
  check(parseLogin, {
    'a code': { input: { code: CODE }, expected: { code: CODE } },
    'a code with every kind of character': {
      input: { code: 'aZ09-_aZ09-_aZ09-_aZ09' },
      expected: { code: 'aZ09-_aZ09-_aZ09-_aZ09' },
    },
    'no body': { input: undefined, error: BAD },
    'no code': { input: {}, error: BAD },
    'a short code': { input: { code: CODE.slice(1) }, error: BAD },
    'a long code': { input: { code: `${CODE}a` }, error: BAD },
    'a code with a space': { input: { code: `${CODE.slice(1)} ` }, error: BAD },
    'a code with a line break': { input: { code: `${CODE}\n` }, error: BAD },
    'a code with a plus sign': { input: { code: `${CODE.slice(1)}+` }, error: BAD },
    'a code that is not text': { input: { code: 5 }, error: BAD },
    'a code that is null': { input: { code: null }, error: BAD },
    'an unknown field': { input: { code: CODE, other: 1 }, error: BAD },
  });
});

test('cleanup body', () => {
  const valid = { action: 'archive', olderThanDays: 30 };
  check(parseCleanup, {
    'the least': { input: valid, expected: valid },
    delete: {
      input: { action: 'delete', olderThanDays: 0 },
      expected: { action: 'delete', olderThanDays: 0 },
    },
    'the most days': {
      input: { ...valid, olderThanDays: CLEANUP_MAX_DAYS },
      expected: { ...valid, olderThanDays: CLEANUP_MAX_DAYS },
    },
    everything: {
      input: { ...valid, cwd: '/work', includeArchived: true, dryRun: false },
      expected: { ...valid, cwd: '/work', includeArchived: true, dryRun: false },
    },
    'no body': { input: undefined, error: BAD },
    'no action': { input: { olderThanDays: 1 }, error: BAD },
    'an unknown action': { input: { action: 'purge', olderThanDays: 1 }, error: BAD },
    'no days': { input: { action: 'archive' }, error: BAD },
    'days as text': { input: { ...valid, olderThanDays: '30' }, error: BAD },
    'a fraction of days': { input: { ...valid, olderThanDays: 1.5 }, error: BAD },
    'negative days': { input: { ...valid, olderThanDays: -1 }, error: BAD },
    'days past the limit': { input: { ...valid, olderThanDays: CLEANUP_MAX_DAYS + 1 }, error: BAD },
    'infinite days': { input: { ...valid, olderThanDays: Infinity }, error: BAD },
    'includeArchived as text': { input: { ...valid, includeArchived: 'yes' }, error: BAD },
    'dryRun as a number': { input: { ...valid, dryRun: 1 }, error: BAD },
    'a relative cwd': { input: { ...valid, cwd: 'work' }, error: BAD },
    'an unknown field': { input: { ...valid, force: true }, error: BAD },
  });
});

test('stream query', () => {
  check((query) => parseStreamQuery(params(query)), {
    'no parameters': { input: '', expected: { sessionId: null, trace: false } },
    'a session': { input: `session=${UUID}`, expected: { sessionId: UUID, trace: false } },
    'a session in upper case': {
      input: `session=${UUID.toUpperCase()}`,
      expected: { sessionId: UUID, trace: false },
    },
    'a session with the trace': {
      input: `session=${UUID}&trace=1`,
      expected: { sessionId: UUID, trace: true },
    },
    'a session that is not a UUID': { input: 'session=abc', error: BAD },
    'an empty session': { input: 'session=', error: BAD },
    'the trace without a session': { input: 'trace=1', error: BAD },
    'a trace of another value': { input: `session=${UUID}&trace=true`, error: BAD },
    'a trace of zero': { input: `session=${UUID}&trace=0`, error: BAD },
    'an empty trace': { input: `session=${UUID}&trace=`, error: BAD },
    'an unknown parameter': { input: `session=${UUID}&other=1`, error: BAD },
  });
});
