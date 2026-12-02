import { SNIFF_BYTES } from '../constants.js';
import { base64Payload, sniffImageType } from '../lib/images.js';

/** @typedef {import('../../../protocol.js').ImageAttachment} ImageAttachment */

/**
 * @param {File} file
 * @returns {Promise<File>} the same bytes typed as their signature says, or untyped when they are no known image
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
export function readImage(file) {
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
