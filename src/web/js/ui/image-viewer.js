import { ICON_MEDIUM } from '../constants.js';
import { make, setChildren } from './dom.js';
import { createOverlay, dialogHead } from './overlay.js';

/** @typedef {import('../lib/store.js').Dialog} Dialog */
/** @typedef {Extract<Dialog, {kind: 'image'}>} ImageDialog */

/**
 * @param {object} deps
 * @param {() => void} deps.onClose
 * @param {(sessionId: string, uuid: string, index: number) => Promise<Blob|string>} deps.onLoad the image, or why it could not be read
 * @param {() => void} deps.fallbackFocus takes focus when the control that opened the viewer is gone
 */
export function createImageViewer({ onClose, onLoad, fallbackFocus }) {
  const {
    el: head,
    heading,
    closeButton,
  } = dialogHead({
    id: 'image-viewer-heading',
    onClose,
    size: ICON_MEDIUM,
  });
  const stage = make('div', { class: 'image-stage' });
  const panel = make(
    'div',
    {
      class: 'dialog image-viewer',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'image-viewer-heading',
    },
    head,
    stage,
  );
  const overlay = createOverlay({ panel, onClose, fallbackFocus });

  /** @type {string|null} */
  let objectUrl = null;
  let ticket = 0;

  function release() {
    if (objectUrl !== null) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  }

  /** @param {ImageDialog} dialog */
  async function open(dialog) {
    const mine = ++ticket;
    setChildren(heading, dialog.label);
    setChildren(stage, make('p', { class: 'muted' }, 'Loading…'));
    closeButton.focus();
    const loaded = await onLoad(dialog.sessionId, dialog.uuid, dialog.index);
    // The viewer may have closed while the image was on its way
    if (mine !== ticket) {
      return;
    }
    if (typeof loaded === 'string') {
      setChildren(stage, make('p', { class: 'dialog-error', role: 'alert' }, loaded));
      return;
    }
    objectUrl = URL.createObjectURL(loaded);
    setChildren(stage, make('img', { class: 'image-full', src: objectUrl, alt: dialog.label }));
  }

  return {
    el: overlay.el,
    /** @param {Dialog|null} dialog */
    update(dialog) {
      const change = overlay.toggle(dialog?.kind === 'image');
      if (change === 'opened' && dialog?.kind === 'image') {
        void open(dialog);
      } else if (change === 'closed') {
        ticket += 1;
        release();
        setChildren(stage);
      }
    },
  };
}
