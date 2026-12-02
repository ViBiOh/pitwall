/** @typedef {import('../protocol.js').ImageAttachment} ImageAttachment */
/** @typedef {import('../protocol.js').ImageMediaType} ImageMediaType */
/** @typedef {import('../protocol.js').ImageMeta} ImageMeta */

const PNG_SIGNATURE = '\x89PNG\r\n\x1a\n';
const JPEG_SIGNATURE = '\xff\xd8\xff';
const GIF_HEADER_RE = /^GIF8[79]a$/;
const GIF_HEADER_BYTES = 6;
// RIFF, a four byte chunk size, then WEBP
const WEBP_HEADER_RE = /^RIFF[\s\S]{4}WEBP$/;
const WEBP_HEADER_BYTES = 12;

/**
 * @param {Buffer} bytes
 * @param {string} signature
 */
const startsWith = (bytes, signature) =>
  bytes.toString('latin1', 0, signature.length) === signature;

/** @type {Record<ImageMediaType, (bytes: Buffer) => boolean>} */
const SIGNATURES = {
  'image/png': (bytes) => startsWith(bytes, PNG_SIGNATURE),
  'image/jpeg': (bytes) => startsWith(bytes, JPEG_SIGNATURE),
  'image/gif': (bytes) => GIF_HEADER_RE.test(bytes.toString('latin1', 0, GIF_HEADER_BYTES)),
  'image/webp': (bytes) => WEBP_HEADER_RE.test(bytes.toString('latin1', 0, WEBP_HEADER_BYTES)),
};

export const IMAGE_MEDIA_TYPES = /** @type {ImageMediaType[]} */ (Object.keys(SIGNATURES));

/**
 * @param {unknown} value
 * @returns {value is ImageMediaType}
 */
export const isImageMediaType = (value) =>
  typeof value === 'string' && Object.hasOwn(SIGNATURES, value);

/**
 * Buffer.from silently skips what is not base64, so only a string that survives the round trip
 * is canonical (standard alphabet, padded, no whitespace or prefix).
 * @param {string} data
 * @returns {Buffer | null}
 */
export function decodeCanonicalBase64(data) {
  const bytes = Buffer.from(data, 'base64');
  return bytes.toString('base64') === data ? bytes : null;
}

/**
 * @param {ImageMediaType} mediaType
 * @param {Buffer} bytes
 */
export const matchesSignature = (mediaType, bytes) => SIGNATURES[mediaType](bytes);

/** @param {ImageAttachment} image @returns {ImageMeta} */
export const imageMeta = ({ mediaType, data }) => ({
  mediaType,
  bytes: Buffer.byteLength(data, 'base64'),
});

/**
 * @param {string} text
 * @param {ImageAttachment[]} images
 * @returns {string | object[]} the content of a user message
 */
export function toContent(text, images) {
  if (images.length === 0) {
    return text;
  }
  const blocks = images.map(({ mediaType, data }) => ({
    type: 'image',
    source: { type: 'base64', media_type: mediaType, data },
  }));
  return text.trim() === '' ? blocks : [...blocks, { type: 'text', text }];
}
