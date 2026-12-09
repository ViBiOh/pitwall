import { FILE_NAME_MAX_CHARS, SNIFF_BYTES } from '../constants.js';
import { formatBytes, oneLine, revealInvisible } from './format.js';

/** @typedef {{name: string, type: string, size: number}} FileLike */
/** @typedef {{kind: string, getAsFile: () => FileLike|null}} TransferItem */
/** @typedef {{items?: ArrayLike<TransferItem>, files?: ArrayLike<FileLike>}} TransferLike */
/** @typedef {{mediaType: string, bytes: number}} ImageInfo */
/** @typedef {Pick<import('../../../protocol.js').ServerLimits, 'maxImages'|'maxImageBytes'|'imageMediaTypes'|'maxFiles'|'maxFileBytes'|'fileExtensions'>} AttachmentLimits */
/** @typedef {import('../../../protocol.js').Attachment} Attachment */
/** @typedef {import('../../../protocol.js').FileAttachment} FileAttachment */
/** @typedef {import('../../../protocol.js').FileMeta} FileMeta */
/** @typedef {import('../../../protocol.js').ImageAttachment} ImageAttachment */

/** @type {Record<string, string>} */
const MEDIA_LABELS = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
};

/** @type {[string, (head: string) => boolean][]} */
const SIGNATURES = [
  ['image/png', (head) => head.startsWith('\x89PNG\r\n\x1a\n')],
  ['image/jpeg', (head) => head.startsWith('\xff\xd8\xff')],
  ['image/gif', (head) => /^GIF8[79]a/.test(head)],
  ['image/webp', (head) => /^RIFF[\s\S]{4}WEBP/.test(head)],
];

// What the server refuses in a file name, which it puts in a quoted attribute
const UNSAFE_NAME_RE = /["<>/\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * @param {string[]} labels
 * @returns {string}
 */
function listLabel(labels) {
  return labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}`;
}

/**
 * @param {string} mediaType
 * @returns {string}
 */
function mediaLabel(mediaType) {
  return MEDIA_LABELS[mediaType] ?? mediaType.replace(/^image\//, '').toUpperCase();
}

/**
 * @param {ImageInfo} image
 * @returns {string}
 */
export function imageChipLabel({ mediaType, bytes }) {
  return `image · ${mediaLabel(mediaType)} · ${formatBytes(bytes)}`;
}

/**
 * @param {FileMeta} file
 * @returns {string}
 */
export function fileChipLabel({ name, bytes }) {
  return `${fileLabel(name)} · ${formatBytes(bytes)}`;
}

/**
 * Pasted files come from `items` in most browsers, and only from `files` in a few.
 * @param {TransferLike} transfer
 * @returns {FileLike[]}
 */
function transferFiles(transfer) {
  const fromItems = Array.from(transfer.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file) => file !== null);
  return fromItems.length > 0 ? fromItems : Array.from(transfer.files ?? []);
}

/**
 * @param {FileLike} file typed by its signature, so only a real image has an image type
 * @param {Pick<AttachmentLimits, 'imageMediaTypes'>} limits
 */
export const isImageFile = (file, limits) =>
  /** @type {string[]} */ (limits.imageMediaTypes).includes(file.type);

/**
 * @param {string} name
 * @param {string[]} extensions lower case, with the dot
 */
const hasExtension = (name, extensions) =>
  extensions.some((extension) => name.toLowerCase().endsWith(extension));

/**
 * @param {FileLike} file
 * @param {AttachmentLimits} limits
 * @returns {boolean} whether it is an image or a text file the server takes
 */
const isAttachable = (file, limits) =>
  isImageFile(file, limits) || hasExtension(file.name, limits.fileExtensions);

/**
 * @param {TransferLike} transfer
 * @param {string[]} extensions of the text files the server takes
 * @returns {FileLike[]} images, typed by their signature only later, and text files
 */
export function pastedFiles(transfer, extensions) {
  return transferFiles(transfer).filter(
    (file) => file.type.startsWith('image/') || hasExtension(file.name, extensions),
  );
}

/**
 * @param {string} name
 * @returns {string} safe to show: no control or invisible characters, bounded length
 */
export function fileLabel(name) {
  return oneLine(revealInvisible(name), FILE_NAME_MAX_CHARS) || 'File';
}

/**
 * @param {string} name
 * @returns {string} the name with what the server refuses replaced
 */
export function wireFileName(name) {
  return name.replace(UNSAFE_NAME_RE, '_');
}

/**
 * @param {FileLike} file
 * @param {AttachmentLimits} limits
 * @returns {string|null}
 */
function fileProblem(file, limits) {
  const name = fileLabel(file.name);
  if (!isAttachable(file, limits)) {
    const images = listLabel(limits.imageMediaTypes.map(mediaLabel));
    return `${name} is not a ${images} image, nor a ${listLabel(limits.fileExtensions)} file`;
  }
  if (file.size === 0) {
    return `${name} is empty`;
  }
  const max = isImageFile(file, limits) ? limits.maxImageBytes : limits.maxFileBytes;
  if (file.size > max) {
    return `${name} is larger than ${formatBytes(max)}`;
  }
  return null;
}

/**
 * @param {number} max
 * @param {string} noun
 */
const atMost = (max, noun) => `At most ${max} ${noun}${max === 1 ? '' : 's'} per message`;

/**
 * @template {FileLike} T
 * @param {FileLike[]} attached files already waiting in the composer
 * @param {T[]} incoming
 * @param {AttachmentLimits} limits
 * @returns {{accepted: T[], problem: string|null}} problem is one toast sized sentence
 */
export function validateAttachments(attached, incoming, limits) {
  /** @type {T[]} */
  const accepted = [];
  /** @type {string[]} */
  const problems = [];
  const count = (/** @type {boolean} */ image) =>
    [...attached, ...accepted].filter((file) => isImageFile(file, limits) === image).length;
  let imageOverflow = false;
  let fileOverflow = false;
  for (const file of incoming) {
    const problem = fileProblem(file, limits);
    const image = isImageFile(file, limits);
    if (problem !== null) {
      problems.push(problem);
    } else if (image && count(true) >= limits.maxImages) {
      imageOverflow = true;
    } else if (!image && count(false) >= limits.maxFiles) {
      fileOverflow = true;
    } else {
      accepted.push(file);
    }
  }
  if (imageOverflow) {
    problems.push(atMost(limits.maxImages, 'image'));
  }
  if (fileOverflow) {
    problems.push(atMost(limits.maxFiles, 'file'));
  }
  const [first, ...rest] = problems;
  if (first === undefined) {
    return { accepted, problem: null };
  }
  return { accepted, problem: rest.length === 0 ? first : `${first} (+${rest.length} more)` };
}

/**
 * @param {Uint8Array} bytes the start of the file, at least SNIFF_BYTES when the file is that long
 * @returns {string|null} the media type the bytes say, which is what the server checks
 */
export function sniffImageType(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, SNIFF_BYTES));
  return SIGNATURES.find(([, matches]) => matches(head))?.[0] ?? null;
}

/**
 * @param {Attachment[]} attachments
 * @returns {{images?: ImageAttachment[], files?: FileAttachment[]}} only the kinds that are present, as a body takes them
 */
export function attachmentFields(attachments) {
  const images = attachments.filter((item) => 'mediaType' in item);
  const files = attachments.filter((item) => 'name' in item);
  return {
    ...(images.length > 0 && { images }),
    ...(files.length > 0 && { files }),
  };
}

/**
 * @param {string} dataUrl
 * @returns {string} the base64 payload without the `data:<type>;base64,` prefix
 */
export function base64Payload(dataUrl) {
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}
