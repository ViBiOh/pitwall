import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { loadStatic, pickVariant } from '../../src/server/static.js';
import { makeCompressibleWebRoot } from '../helpers/app.js';
import { makeTmpDir, makeWebRoot } from '../helpers/tmp.js';

/** @typedef {import('../../src/server/static.js').StaticFile} StaticFile */

/**
 * @param {Map<string, StaticFile>} files
 * @param {string} path
 */
function entryOf(files, path) {
  const file = files.get(path);
  assert.ok(file, path);
  return file;
}

/** @param {('br' | 'gzip')[]} encodings */
const fakeFile = (encodings) => ({
  body: Buffer.from('plain'),
  type: 'text/css',
  encoded: new Map(encodings.map((encoding) => [encoding, Buffer.from(encoding)])),
});

test('loadStatic maps listed files to their content types', async (t) => {
  const files = await loadStatic(await makeWebRoot(t));
  assert.deepEqual([...files.keys()].sort(), [
    '/',
    '/icon.svg',
    '/index.html',
    '/js/main.js',
    '/styles.css',
  ]);
  assert.equal(files.get('/')?.type, 'text/html; charset=utf-8');
  assert.equal(files.get('/')?.body.toString(), '<!doctype html><title>x</title>');
  assert.equal(files.get('/styles.css')?.type, 'text/css; charset=utf-8');
  assert.equal(files.get('/js/main.js')?.type, 'text/javascript; charset=utf-8');
  assert.equal(files.get('/icon.svg')?.type, 'image/svg+xml');
});

test('the web app manifest is served as application/manifest+json', async (t) => {
  const root = await makeWebRoot(t);
  await writeFile(join(root, 'manifest.webmanifest'), '{}');
  await writeFile(join(root, 'files.json'), JSON.stringify(['manifest.webmanifest']));
  const files = await loadStatic(root);
  assert.equal(files.get('/manifest.webmanifest')?.type, 'application/manifest+json');
});

test('files.json itself is not served', async (t) => {
  assert.equal((await loadStatic(await makeWebRoot(t))).has('/files.json'), false);
});

test('a disallowed extension is a startup error', async (t) => {
  const root = await makeWebRoot(t);
  await writeFile(join(root, 'data.json'), '{}');
  await writeFile(join(root, 'files.json'), JSON.stringify(['data.json']));
  await assert.rejects(loadStatic(root), /Unsupported static file type: data.json/);
});

test('a listed path that escapes the root is a startup error', async (t) => {
  const root = await makeWebRoot(t);
  await writeFile(join(root, 'files.json'), JSON.stringify(['../outside.js']));
  await assert.rejects(loadStatic(root), /escapes the web root/);
});

test('a missing listed file is a startup error', async (t) => {
  const root = await makeWebRoot(t);
  await writeFile(join(root, 'files.json'), JSON.stringify(['gone.js']));
  await assert.rejects(loadStatic(root), { code: 'ENOENT' });
  await assert.rejects(loadStatic(await makeTmpDir(t)), { code: 'ENOENT' });
});

test('loadStatic keeps a compressed copy only where it is smaller', async (t) => {
  const files = await loadStatic(await makeCompressibleWebRoot(t));
  const page = entryOf(files, '/index.html');
  const decoders = { br: brotliDecompressSync, gzip: gunzipSync };
  assert.deepEqual([...page.encoded.keys()].sort(), ['br', 'gzip']);
  for (const [encoding, body] of page.encoded) {
    assert.ok(body.length < page.body.length, encoding);
    assert.deepEqual(decoders[encoding](body), page.body, encoding);
  }
  assert.equal(entryOf(files, '/'), page);
  for (const path of ['/noise.js', '/tiny.css']) {
    assert.equal(entryOf(files, path).encoded.size, 0, path);
  }
});

test('pickVariant honors the preference order, q=0 and the wildcard', () => {
  const cases = {
    'no header': { header: undefined, expected: null },
    'empty header': { header: '', expected: null },
    'identity only': { header: 'identity', expected: null },
    'an encoding that is not stored': { header: 'deflate', expected: null },
    'gzip only': { header: 'gzip', expected: 'gzip' },
    'br only': { header: 'br', expected: 'br' },
    'br wins over gzip in any order': { header: 'gzip, br', expected: 'br' },
    'br wins when both carry weights': { header: 'gzip;q=1, br;q=0.5', expected: 'br' },
    'upper case and spaces': { header: ' GZIP ; Q=1 ', expected: 'gzip' },
    'br refused': { header: 'br;q=0, gzip', expected: 'gzip' },
    'everything refused': { header: 'br;q=0, gzip;q=0', expected: null },
    'a zero with decimals': { header: 'br;q=0.0, gzip;q=0.000', expected: null },
    'an unreadable weight counts as a refusal': { header: 'br;q=abc, gzip', expected: 'gzip' },
    wildcard: { header: '*', expected: 'br' },
    'wildcard refused': { header: '*;q=0', expected: null },
    'wildcard with br refused': { header: 'br;q=0, *', expected: 'gzip' },
    'wildcard and gzip refused': { header: 'gzip;q=0, *', expected: 'br' },
    'an explicit refusal beats a later wildcard': { header: 'br;q=0, gzip;q=0, *', expected: null },
  };
  const file = fakeFile(['br', 'gzip']);
  for (const [name, { header, expected }] of Object.entries(cases)) {
    const picked = pickVariant(file, header);
    assert.equal(picked.encoding, expected, name);
    assert.deepEqual(picked.body, expected ? Buffer.from(expected) : file.body, name);
  }
});

test('pickVariant never offers an encoding that was not stored', () => {
  const cases = {
    'gzip only, br and gzip accepted': {
      encodings: ['gzip'],
      header: 'br, gzip',
      expected: 'gzip',
    },
    'gzip only, br accepted': { encodings: ['gzip'], header: 'br', expected: null },
    'gzip only, wildcard': { encodings: ['gzip'], header: '*', expected: 'gzip' },
    'br only, gzip accepted': { encodings: ['br'], header: 'gzip', expected: null },
    'nothing stored, everything accepted': { encodings: [], header: 'br, gzip, *', expected: null },
  };
  for (const [name, { encodings, header, expected }] of Object.entries(cases)) {
    const picked = pickVariant(fakeFile(/** @type {('br' | 'gzip')[]} */ (encodings)), header);
    assert.equal(picked.encoding, expected, name);
  }
});
