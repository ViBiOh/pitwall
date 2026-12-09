import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FILE_NAME_MAX_CHARS,
  MAX_BODY_BYTES,
  MAX_ATTACHMENT_BODY_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_PROMPT_CHARS,
} from '../../src/server/constants.js';
import {
  decodeCanonicalBase64,
  imageMeta,
  isImageMediaType,
  matchesSignature,
} from '../../src/server/images.js';
import { startTestApp } from '../helpers/app.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { rawExchange } from '../helpers/http.js';
import { attachment, imageBytes } from '../helpers/images.js';

const MEDIA_TYPES = /** @type {const} */ (['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

test('only the four web image types are accepted', () => {
  for (const type of MEDIA_TYPES) {
    assert.equal(isImageMediaType(type), true, type);
  }
  for (const value of [
    'image/svg+xml',
    'image/bmp',
    'text/plain',
    'IMAGE/PNG',
    '',
    'toString',
    '__proto__',
    5,
    null,
    undefined,
  ]) {
    assert.equal(isImageMediaType(value), false, String(value));
  }
});

test('signatures must match the declared type', () => {
  for (const declared of MEDIA_TYPES) {
    for (const actual of MEDIA_TYPES) {
      assert.equal(
        matchesSignature(declared, imageBytes(actual)),
        declared === actual,
        `${declared} ${actual}`,
      );
    }
  }
  assert.equal(matchesSignature('image/png', Buffer.alloc(0)), false);
  assert.equal(matchesSignature('image/gif', Buffer.from('GIF87a')), true);
  assert.equal(matchesSignature('image/gif', Buffer.from('GIF90a')), false);
  assert.equal(matchesSignature('image/webp', Buffer.from('RIFF1234WEBX')), false);
});

test('only canonical base64 decodes', () => {
  const data = Buffer.from('hello world').toString('base64');
  const cases = {
    canonical: [data, true],
    'with a data url prefix': [`data:image/png;base64,${data}`, false],
    'with whitespace': [`${data.slice(0, 4)} ${data.slice(4)}`, false],
    'with a newline': [`${data}\n`, false],
    'url safe alphabet': ['a-b_', false],
    'missing padding': [data.replace(/=+$/, ''), false],
    'garbage characters': ['!!!!', false],
    empty: ['', true],
  };
  for (const [name, [input, canonical]] of Object.entries(cases)) {
    const decoded = decodeCanonicalBase64(String(input));
    assert.equal(decoded !== null, canonical, name);
  }
  assert.equal(decodeCanonicalBase64(data)?.toString(), 'hello world');
});

test('metadata is the media type and the decoded size', () => {
  assert.deepEqual(imageMeta(attachment('image/gif', 10)), { mediaType: 'image/gif', bytes: 16 });
});

/** @param {import('node:test').TestContext} t */
async function start(t) {
  const fake = createFakeAgent();
  const app = await startTestApp(t, { agent: fake.agent });
  return { ...fake, ...app };
}

/**
 * @param {Awaited<ReturnType<typeof start>>} ctx
 * @param {object} json
 */
async function createSession(ctx, json = {}) {
  const created = await ctx.call({ method: 'POST', path: '/api/sessions', json });
  assert.equal(created.status, 201);
  return created.json.session.id;
}

test('a new session can start with images and the log keeps no pixels', async (t) => {
  const ctx = await start(t);
  const png = attachment('image/png');
  const sessionId = await createSession(ctx, { prompt: 'what is this', images: [png] });
  const { message } = await ctx.queries[0].nextUserMessage();
  assert.deepEqual(message.content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.data } },
    { type: 'text', text: 'what is this' },
  ]);
  const stream = await ctx.open({ path: `/api/stream?session=${sessionId}` });
  const { data: logged } = await stream.nextWhere((frame) => frame.event === 'event');
  assert.deepEqual(logged.images, [{ mediaType: 'image/png', bytes: imageBytes().length }]);
  assert.equal(JSON.stringify(logged).includes(png.data), false);
  const summaries = await ctx.call({ path: '/api/sessions' });
  assert.equal(summaries.text.includes(png.data), false);
});

test('a message can carry images with or without text', async (t) => {
  const ctx = await start(t);
  const sessionId = await createSession(ctx);
  const jpeg = attachment('image/jpeg');
  const cases = {
    'text and images': { text: 'look', images: [jpeg, attachment('image/webp')] },
    'images only': { text: '', images: [jpeg] },
    'maximum count': { text: 'many', images: Array(MAX_IMAGES).fill(jpeg) },
  };
  for (const [name, json] of Object.entries(cases)) {
    const sent = await ctx.call({
      method: 'POST',
      path: `/api/sessions/${sessionId}/messages`,
      json,
    });
    assert.equal(sent.status, 202, name);
    const { message } = await ctx.queries[0].nextUserMessage();
    assert.equal(
      message.content.filter((/** @type {any} */ block) => block.type === 'image').length,
      json.images.length,
      name,
    );
  }
});

test('a message can carry files next to images, and a new session can start with one', async (t) => {
  const ctx = await start(t);
  const file = { name: 'ci.yml', text: 'on: push' };
  const fileBlock = {
    type: 'text',
    text: '<attached-file name="ci.yml">\non: push\n</attached-file>',
  };
  const sessionId = await createSession(ctx, { files: [file] });
  assert.deepEqual((await ctx.queries[0].nextUserMessage()).message.content, [fileBlock]);

  const png = attachment('image/png');
  const sent = await ctx.call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/messages`,
    json: { text: 'why', images: [png], files: [file] },
  });
  assert.equal(sent.status, 202);
  assert.deepEqual((await ctx.queries[0].nextUserMessage()).message.content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.data } },
    { type: 'text', text: 'why' },
    fileBlock,
  ]);
});

test('image bodies are validated strictly', async (t) => {
  const ctx = await start(t);
  const sessionId = await createSession(ctx);
  const png = attachment('image/png');
  /** @type {Record<string, {text: string, images?: unknown}>} */
  const cases = {
    'unknown media type': { text: 'x', images: [{ ...png, mediaType: 'image/svg+xml' }] },
    'media type from the prototype': { text: 'x', images: [{ ...png, mediaType: 'constructor' }] },
    'content of another type': { text: 'x', images: [{ ...png, mediaType: 'image/jpeg' }] },
    'data url prefix': {
      text: 'x',
      images: [{ ...png, data: `data:image/png;base64,${png.data}` }],
    },
    'whitespace in data': {
      text: 'x',
      images: [{ ...png, data: `${png.data.slice(0, 8)}\n${png.data.slice(8)}` }],
    },
    'data not a string': { text: 'x', images: [{ ...png, data: 5 }] },
    'extra image field': { text: 'x', images: [{ ...png, name: 'a.png' }] },
    'image not an object': { text: 'x', images: ['abc'] },
    'image null': { text: 'x', images: [null] },
    'too many images': { text: 'x', images: Array(MAX_IMAGES + 1).fill(png) },
    'empty list': { text: 'x', images: [] },
    'images not a list': { text: 'x', images: png },
    'blank text without images': { text: '  ' },
    'blank text with an empty list': { text: '', images: [] },
    'text too long': { text: 'a'.repeat(MAX_PROMPT_CHARS + 1), images: [png] },
  };
  for (const [name, json] of Object.entries(cases)) {
    const sent = await ctx.call({
      method: 'POST',
      path: `/api/sessions/${sessionId}/messages`,
      json,
    });
    assert.equal(sent.status, 400, name);
    assert.equal(sent.json.error.code, 'bad_request', name);
    const created = await ctx.call({
      method: 'POST',
      path: '/api/sessions',
      json: { prompt: json.text, images: json.images },
    });
    assert.equal(created.status, 400, `create: ${name}`);
  }
});

test('an image over the size limit is 413, exactly at the limit is accepted', async (t) => {
  const ctx = await start(t);
  const sessionId = await createSession(ctx);
  const path = `/api/sessions/${sessionId}/messages`;
  const over = await ctx.call({
    method: 'POST',
    path,
    json: { text: '', images: [attachment('image/png', MAX_IMAGE_BYTES - 7)] },
  });
  assert.equal(over.status, 413);
  assert.equal(over.json.error.code, 'payload_too_large');
  const exact = await ctx.call({
    method: 'POST',
    path,
    json: { text: '', images: [attachment('image/png', MAX_IMAGE_BYTES - 8)] },
  });
  assert.equal(exact.status, 202);
});

test('the largest allowed request fits the body limit and anything bigger is 413', async (t) => {
  const ctx = await start(t);
  const sessionId = await createSession(ctx);
  const largest = {
    text: 'a'.repeat(MAX_PROMPT_CHARS),
    images: Array(MAX_IMAGES).fill(attachment('image/png', MAX_IMAGE_BYTES - 8)),
    files: Array(MAX_FILES).fill({
      name: `${'n'.repeat(FILE_NAME_MAX_CHARS - 5)}.json`,
      text: '\u0001'.repeat(MAX_FILE_BYTES),
    }),
  };
  assert.equal(JSON.stringify(largest).length < MAX_ATTACHMENT_BODY_BYTES, true);
  const sent = await ctx.call({
    method: 'POST',
    path: `/api/sessions/${sessionId}/messages`,
    json: largest,
  });
  assert.equal(sent.status, 202);

  const head = [
    `POST /api/sessions/${sessionId}/messages HTTP/1.1`,
    'Host: localhost:33044',
    'Origin: http://localhost:33044',
    `Authorization: Bearer ${ctx.token}`,
    'Content-Type: application/json',
    `Content-Length: ${MAX_ATTACHMENT_BODY_BYTES + 1}`,
    '',
    '',
  ].join('\r\n');
  const declared = await rawExchange(ctx.socketPath, [head]);
  assert.equal(declared.status, 413);
});

test('the larger body limit applies to image routes only', async (t) => {
  const ctx = await start(t);
  const sessionId = await createSession(ctx);
  for (const path of [`/api/sessions/${sessionId}/mode`, `/api/sessions/${sessionId}/interrupt`]) {
    const head = [
      `POST ${path} HTTP/1.1`,
      'Host: localhost:33044',
      'Origin: http://localhost:33044',
      `Authorization: Bearer ${ctx.token}`,
      'Content-Type: application/json',
      `Content-Length: ${MAX_BODY_BYTES + 1}`,
      '',
      '',
    ].join('\r\n');
    assert.equal((await rawExchange(ctx.socketPath, [head])).status, 413, path);
  }
});
