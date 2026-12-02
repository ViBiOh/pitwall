/** @typedef {import('../../src/protocol.js').ImageAttachment} ImageAttachment */
/** @typedef {import('../../src/protocol.js').ImageMediaType} ImageMediaType */

/** @type {Record<ImageMediaType, Buffer>} */
const SIGNATURES = {
  'image/png': Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
  'image/jpeg': Buffer.from('\xff\xd8\xff\xe0', 'latin1'),
  'image/gif': Buffer.from('GIF89a', 'latin1'),
  'image/webp': Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]),
};

/**
 * @param {ImageMediaType} [mediaType]
 * @param {number} [extraBytes] zero bytes after the signature
 * @returns {Buffer}
 */
export const imageBytes = (mediaType = 'image/png', extraBytes = 16) =>
  Buffer.concat([SIGNATURES[mediaType], Buffer.alloc(extraBytes)]);

/**
 * @param {ImageMediaType} [mediaType]
 * @param {number} [extraBytes]
 * @returns {ImageAttachment}
 */
export const attachment = (mediaType = 'image/png', extraBytes) => ({
  mediaType,
  data: imageBytes(mediaType, extraBytes).toString('base64'),
});

export const PNG_BASE64 = imageBytes('image/png').toString('base64');
