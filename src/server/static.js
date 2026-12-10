import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

export const CSS_CONTENT_TYPE = 'text/css; charset=utf-8';
export const SVG_CONTENT_TYPE = 'image/svg+xml';

const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', CSS_CONTENT_TYPE],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', SVG_CONTENT_TYPE],
  ['.webmanifest', 'application/manifest+json'],
]);

/**
 * body is the file as it is; a compressed copy exists only where it is smaller.
 * @typedef {{body: Buffer, type: string, encoded: Map<'br' | 'gzip', Buffer>}} StaticFile
 */

/** @type {('br' | 'gzip')[]} the encodings in the order they are preferred */
const ENCODINGS = ['br', 'gzip'];

/**
 * @param {string | undefined} header
 * @param {string} encoding
 * @returns {boolean}
 */
function accepts(header, encoding) {
  let allowed = false;
  for (const part of (header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const quality = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
    const refused = quality !== undefined && !(Number(quality.slice(2)) > 0);
    if (name.trim() === encoding) {
      return !refused;
    }
    allowed ||= name.trim() === '*' && !refused;
  }
  return allowed;
}

/**
 * @param {StaticFile} file
 * @param {string | undefined} acceptEncoding the request's Accept-Encoding header
 * @returns {{encoding: 'br' | 'gzip' | null, body: Buffer}}
 */
export function pickVariant(file, acceptEncoding) {
  for (const encoding of ENCODINGS) {
    const body = file.encoded.get(encoding);
    if (body && accepts(acceptEncoding, encoding)) {
      return { encoding, body };
    }
  }
  return { encoding: null, body: file.body };
}

/**
 * @param {Buffer} body
 * @returns {Map<'br' | 'gzip', Buffer>}
 */
function compress(body) {
  const copies = {
    br: brotliCompressSync(body, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length,
      },
    }),
    gzip: gzipSync(body, { level: zlibConstants.Z_BEST_COMPRESSION }),
  };
  return new Map(
    ENCODINGS.flatMap((encoding) =>
      copies[encoding].length < body.length ? [[encoding, copies[encoding]]] : [],
    ),
  );
}

/**
 * @param {Buffer} body
 * @param {string} type
 * @returns {StaticFile}
 */
export function toStaticFile(body, type) {
  return { body, type, encoded: compress(body) };
}

/**
 * @param {string} webRoot
 * @returns {Promise<Map<string, StaticFile>>}
 */
export async function loadStatic(webRoot) {
  const root = resolve(webRoot);
  const listed = JSON.parse(await readFile(join(root, 'files.json'), 'utf8'));
  const files = new Map();
  for (const relative of listed) {
    const type = CONTENT_TYPES.get(extname(relative));
    if (!type) {
      throw new Error(`Unsupported static file type: ${relative}`);
    }
    const absolute = resolve(root, relative);
    if (!absolute.startsWith(root + sep)) {
      throw new Error(`Static file escapes the web root: ${relative}`);
    }
    const entry = toStaticFile(await readFile(absolute), type);
    files.set(`/${relative}`, entry);
    if (relative === 'index.html') {
      files.set('/', entry);
    }
  }
  return files;
}
