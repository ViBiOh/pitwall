import { ICON_MEDIUM } from '../constants.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { closeOnBackdrop, trapTab } from './trap.js';

/** @typedef {import('../lib/store.js').Dialog} Dialog */
/** @typedef {Extract<Dialog, {kind: 'image'}>} ImageDialog */

/**
 * @param {object} deps
 * @param {() => void} deps.onClose
 * @param {(sessionId: string, uuid: string, index: number) => Promise<Blob|string>} deps.onLoad the image, or why it could not be read
 * @param {() => void} deps.fallbackFocus takes focus when the control that opened the viewer is gone
 */
export function createImageViewer({ onClose, onLoad, fallbackFocus }) {
  const heading = make('h2', { id: 'image-viewer-heading' });
  const close = make(
    'button',
    { type: 'button', class: 'icon-button', 'aria-label': 'Close', on: { click: () => onClose() } },
    icon('x', ICON_MEDIUM),
  );
  const stage = make('div', { class: 'image-stage' });
  const panel = make(
    'div',
    {
      class: 'dialog image-viewer',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'image-viewer-heading',
    },
    make('div', { class: 'dialog-head' }, heading, close),
    stage,
  );
  const root = make('div', { class: 'overlay', hidden: true }, panel);

  let opener = /** @type {Element|null} */ (null);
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
    opener = document.activeElement;
    const mine = ++ticket;
    setChildren(heading, dialog.label);
    setChildren(stage, make('p', { class: 'muted' }, 'Loading…'));
    close.focus();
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

  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      trapTab(panel, event);
    }
  });
  closeOnBackdrop(root, onClose);

  return {
    el: root,
    /** @param {Dialog|null} dialog */
    update(dialog) {
      const wasHidden = root.hidden;
      root.hidden = dialog?.kind !== 'image';
      if (dialog?.kind === 'image' && wasHidden) {
        void open(dialog);
      } else if (root.hidden && !wasHidden) {
        ticket += 1;
        release();
        setChildren(stage);
        if (opener instanceof HTMLElement && opener.isConnected) {
          opener.focus();
        } else {
          fallbackFocus();
        }
      }
    },
  };
}
