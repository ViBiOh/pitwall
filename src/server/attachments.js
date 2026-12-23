import { imageMeta } from './images.js';

/** @typedef {import('../protocol.js').Attachment} Attachment */
/** @typedef {import('../protocol.js').FileAttachment} FileAttachment */
/** @typedef {import('../protocol.js').FileMeta} FileMeta */
/** @typedef {import('../protocol.js').ImageAttachment} ImageAttachment */
/** @typedef {import('../protocol.js').ImageMeta} ImageMeta */

// Each file is a text block of its own, so the whole block is the frame and the text inside may hold anything
const FILE_BLOCK_RE = /^<attached-file name="([^"<>\n]+)">\n([\s\S]*)\n<\/attached-file>$/;

/**
 * @param {Attachment} item
 * @returns {item is ImageAttachment}
 */
export const isImage = (item) => 'mediaType' in item;

/**
 * @param {Attachment} item
 * @returns {item is FileAttachment}
 */
export const isFile = (item) => !isImage(item);

/** @param {FileAttachment} file @returns {FileMeta} */
const fileMeta = ({ name, text }) => ({ name, bytes: Buffer.byteLength(text) });

/**
 * @param {Attachment[]} attachments
 * @returns {{images?: ImageMeta[], files?: FileMeta[]}} only the kinds that are present
 */
export function attachmentMeta(attachments) {
  const images = attachments.filter(isImage).map(imageMeta);
  const files = attachments.filter(isFile).map(fileMeta);
  return {
    ...(images.length > 0 && { images }),
    ...(files.length > 0 && { files }),
  };
}

/**
 * An image counts by the length of its base64 text, which is what the queue keeps in memory.
 * @param {string} text
 * @param {Attachment[]} attachments
 * @returns {number}
 */
export const payloadBytes = (text, attachments) =>
  attachments.reduce(
    (sum, item) => sum + (isImage(item) ? item.data.length : Buffer.byteLength(item.text)),
    Buffer.byteLength(text),
  );

/** @param {FileAttachment} file */
const fileBlockText = ({ name, text }) =>
  `<attached-file name="${name}">\n${text}\n</attached-file>`;

/**
 * @param {string} text a text block of a user message
 * @returns {FileMeta | null} the file the block carries, null for typed text
 */
export function parseFileBlock(text) {
  const match = FILE_BLOCK_RE.exec(text);
  return match ? { name: match[1], bytes: Buffer.byteLength(match[2]) } : null;
}

/**
 * The typed text comes before the files: Claude Code titles a past session with its first text.
 * @param {string} text
 * @param {Attachment[]} attachments
 * @returns {string | object[]} the content of a user message
 */
export function toContent(text, attachments) {
  if (attachments.length === 0) {
    return text;
  }
  const images = attachments.filter(isImage).map(({ mediaType, data }) => ({
    type: 'image',
    source: { type: 'base64', media_type: mediaType, data },
  }));
  const files = attachments
    .filter(isFile)
    .map((file) => ({ type: 'text', text: fileBlockText(file) }));
  const typed = text.trim() === '' ? [] : [{ type: 'text', text }];
  return [...images, ...typed, ...files];
}
