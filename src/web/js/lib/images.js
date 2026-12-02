import { FILE_NAME_MAX_CHARS, SNIFF_BYTES } from '../constants.js';
import { formatBytes, oneLine, revealInvisible } from './format.js';

/** @typedef {{name: string, type: string, size: number}} FileLike */
/** @typedef {{kind: string, getAsFile: () => FileLike|null}} TransferItem */
/** @typedef {{items?: ArrayLike<TransferItem>, files?: ArrayLike<FileLike>}} TransferLike */
/** @typedef {{mediaType: string, bytes: number}} ImageInfo */
/** @typedef {Pick<import('../../../protocol.js').ServerLimits, 'maxImages'|'maxImageBytes'|'imageMediaTypes'>} ImageLimits */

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

/**
 * @param {string[]} mediaTypes
 * @returns {string}
 */
function acceptedLabel(mediaTypes) {
  const labels = mediaTypes.map(mediaLabel);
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
 * @param {TransferLike} transfer
 * @returns {FileLike[]}
 */
export function pastedImages(transfer) {
  return transferFiles(transfer).filter((file) => file.type.startsWith('image/'));
}

/**
 * @param {string} name
 * @returns {string} safe to show: no control or invisible characters, bounded length
 */
export function fileLabel(name) {
  return oneLine(revealInvisible(name), FILE_NAME_MAX_CHARS) || 'Image';
}

/**
 * @param {FileLike} file
 * @param {ImageLimits} limits
 * @returns {string|null}
 */
function fileProblem(file, limits) {
  const name = fileLabel(file.name);
  if (!(/** @type {string[]} */ (limits.imageMediaTypes).includes(file.type))) {
    return `${name} is not a ${acceptedLabel(limits.imageMediaTypes)} image`;
  }
  if (file.size === 0) {
    return `${name} is empty`;
  }
  if (file.size > limits.maxImageBytes) {
    return `${name} is larger than ${formatBytes(limits.maxImageBytes)}`;
  }
  return null;
}

/**
 * @template {FileLike} T
 * @param {number} attached images already waiting in the composer
 * @param {T[]} incoming
 * @param {ImageLimits} limits
 * @returns {{accepted: T[], problem: string|null}} problem is one toast sized sentence
 */
export function validateImages(attached, incoming, limits) {
  /** @type {T[]} */
  const accepted = [];
  /** @type {string[]} */
  const problems = [];
  let overflow = false;
  for (const file of incoming) {
    const problem = fileProblem(file, limits);
    if (problem !== null) {
      problems.push(problem);
    } else if (attached + accepted.length >= limits.maxImages) {
      overflow = true;
    } else {
      accepted.push(file);
    }
  }
  if (overflow) {
    problems.push(
      `At most ${limits.maxImages} ${limits.maxImages === 1 ? 'image' : 'images'} per message`,
    );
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
 * @param {string} dataUrl
 * @returns {string} the base64 payload without the `data:<type>;base64,` prefix
 */
export function base64Payload(dataUrl) {
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}
