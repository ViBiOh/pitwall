import { ICON_MEDIUM } from '../constants.js';
import { make, setChildren } from './dom.js';
import { createTicket } from '../lib/ticket.js';
import { createDialog, errorLine } from './overlay.js';

/** @typedef {import('../lib/state.js').Dialog} Dialog */
/** @typedef {Extract<Dialog, {kind: 'image'}>} ImageDialog */

/**
 * @param {object} deps
 * @param {() => void} deps.onClose
 * @param {(sessionId: string, uuid: string, index: number) => Promise<import('../lib/attempt.js').Answer<Blob>>} deps.onLoad the image, or why it could not be read
 * @param {() => void} deps.fallbackFocus takes focus when the control that opened the viewer is gone
 */
export function createImageViewer({ onClose, onLoad, fallbackFocus }) {
  const stage = make('div', { class: 'image-stage' });
  const viewer = createDialog({
    name: 'image-viewer',
    className: 'image-viewer',
    kind: 'image',
    size: ICON_MEDIUM,
    onClose,
    fallbackFocus,
    children: [stage],
    onOpen: (dialog) => void open(dialog),
    onHide: () => {
      ticket.cancel();
      release();
      setChildren(stage);
    },
  });

  /** @type {string|null} */
  let objectUrl = null;
  const ticket = createTicket();

  function release() {
    if (objectUrl !== null) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  }

  /** @param {ImageDialog} dialog */
  async function open(dialog) {
    const mine = ticket.begin();
    setChildren(viewer.heading, dialog.label);
    setChildren(stage, make('p', { class: 'muted' }, 'Loading…'));
    viewer.closeButton?.focus();
    const loaded = await onLoad(dialog.sessionId, dialog.uuid, dialog.index);
    // The viewer may have closed while the image was on its way
    if (ticket.isStale(mine)) {
      return;
    }
    if (!loaded.ok) {
      setChildren(stage, errorLine({ text: loaded.message }));
      return;
    }
    objectUrl = URL.createObjectURL(loaded.value);
    setChildren(stage, make('img', { class: 'image-full', src: objectUrl, alt: dialog.label }));
  }

  return {
    el: viewer.el,
    /** @param {Dialog|null} dialog */
    update(dialog) {
      viewer.sync(dialog);
    },
  };
}
