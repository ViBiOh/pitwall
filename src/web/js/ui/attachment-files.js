import { SNIFF_BYTES } from '../constants.js';
import {
  base64Payload,
  isImageFile,
  sniffImageType,
  wireFileName,
} from '../lib/attachment-types.js';

/** @typedef {import('../../../protocol.js').Attachment} Attachment */
/** @typedef {import('../../../protocol.js').ImageAttachment} ImageAttachment */

/**
 * @param {File} file
 * @returns {Promise<File>} the same bytes typed as their signature says, or untyped when they are no known image, as a text file is
 */
async function identifyImage(file) {
  let type = '';
  try {
    type = sniffImageType(new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer())) ?? '';
  } catch {
    // An unreadable file stays untyped and is rejected like any other non image.
  }
  return type === file.type ? file : new File([file], file.name, { type });
}

/**
 * @param {File[]} files
 * @returns {Promise<File[]>}
 */
export function identifyImages(files) {
  return Promise.all(files.map(identifyImage));
}

/**
 * @param {File} file a file whose type came from identifyImages
 * @returns {Promise<ImageAttachment>}
 */
function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () =>
      resolve({
        mediaType: /** @type {ImageAttachment['mediaType']} */ (file.type),
        data: base64Payload(String(reader.result)),
      }),
    );
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsDataURL(file);
  });
}

/**
 * @param {File} file a file whose type came from identifyImages
 * @param {import('../lib/attachment-types.js').AttachmentLimits} limits
 * @returns {Promise<Attachment>}
 */
export async function readAttachment(file, limits) {
  if (isImageFile(file, limits)) {
    return readImage(file);
  }
  return { name: wireFileName(file.name), text: await file.text() };
}
