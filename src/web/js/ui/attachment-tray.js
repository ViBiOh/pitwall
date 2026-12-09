import { ICON_LARGE, ICON_SMALL } from '../constants.js';
import { formatBytes } from '../lib/format.js';
import { fileLabel } from '../lib/attachment-types.js';
import { make, reconcile } from './dom.js';
import { icon } from './icons.js';

/** @typedef {import('../lib/attachments.js').Attachment<File>} Attachment */

/**
 * @param {object} deps
 * @param {(key: string) => void} deps.onRemove
 */
export function createAttachmentTray({ onRemove }) {
  const list = make('ul', { class: 'thumbs', 'aria-label': 'Attachments', hidden: true });

  /**
   * @param {Attachment} item
   * @param {number} position
   */
  function render(item, position) {
    const name = fileLabel(item.file.name);
    // identifyImages leaves only real images typed
    const kind = item.file.type.startsWith('image/') ? 'image' : 'file';
    const label = `${kind === 'image' ? 'Image' : 'File'} ${position + 1}: ${name}`;
    const preview =
      kind === 'image'
        ? make('img', { class: 'thumb-image', src: item.url, alt: label, draggable: false })
        : make(
            'span',
            { class: 'thumb-file', role: 'img', 'aria-label': label },
            icon('file', ICON_LARGE),
            make('span', { class: 'thumb-name' }, name),
          );
    const thumb = make(
      'li',
      { class: 'thumb', title: `${name} · ${formatBytes(item.file.size)}` },
      preview,
      make(
        'button',
        {
          type: 'button',
          class: 'thumb-remove',
          'aria-label': `Remove ${kind} ${position + 1}`,
          on: { click: () => onRemove(item.key) },
        },
        icon('x', ICON_SMALL),
      ),
    );
    if (kind === 'image') {
      preview.addEventListener('error', () => preview.replaceWith(icon('image', ICON_LARGE)));
    }
    return thumb;
  }

  return {
    el: list,
    /** @param {Attachment[]} items */
    update(items) {
      list.hidden = items.length === 0;
      const entries = new Map(items.map((item, position) => [item.key, { item, position }]));
      /** @param {string} key */
      const entryOf = (key) =>
        /** @type {{item: Attachment, position: number}} */ (entries.get(key));
      reconcile(
        list,
        items.map((item) => item.key),
        (key) => `${entryOf(key).position}|${entryOf(key).item.url}`,
        (key) => render(entryOf(key).item, entryOf(key).position),
      );
    },
  };
}
