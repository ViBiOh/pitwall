import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

export const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

/** @typedef {{body: Buffer, etag: string}} Variant */
/**
 * body and etag are the file as it is; a compressed copy exists only where it is smaller.
 * @typedef {{body: Buffer, type: string, etag: string, encoded: Map<'br' | 'gzip', Variant>}} StaticFile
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
 * @returns {{encoding: 'br' | 'gzip' | null, body: Buffer, etag: string}}
 */
export function pickVariant(file, acceptEncoding) {
  for (const encoding of ENCODINGS) {
    const variant = file.encoded.get(encoding);
    if (variant && accepts(acceptEncoding, encoding)) {
      return { encoding, ...variant };
    }
  }
  return { encoding: null, body: file.body, etag: file.etag };
}

/**
 * @param {Buffer} body
 * @param {string} hash
 * @returns {Map<'br' | 'gzip', Variant>}
 */
function compress(body, hash) {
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
      copies[encoding].length < body.length
        ? [[encoding, { body: copies[encoding], etag: `"${hash}-${encoding}"` }]]
        : [],
    ),
  );
}

/**
 * @param {Buffer} body
 * @param {string} type
 * @returns {StaticFile}
 */
export function toStaticFile(body, type) {
  const hash = createHash('sha256').update(body).digest('base64url');
  return { body, type, etag: `"${hash}"`, encoded: compress(body, hash) };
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
