import { ICON_MEDIUM } from '../constants.js';
import { make, setChildren } from './dom.js';
import { createTicket } from '../lib/ticket.js';
import { createDialog, errorLine } from './overlay.js';

const FIT_TITLE = 'Show at actual size';
const ACTUAL_TITLE = 'Fit to the window';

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
    const img = /** @type {HTMLImageElement} */ (
      make('img', { class: 'image-full', src: objectUrl, alt: dialog.label })
    );
    const zoom = make(
      'button',
      {
        type: 'button',
        class: 'image-zoom',
        'aria-label': 'Actual size',
        'aria-pressed': 'false',
        title: FIT_TITLE,
        on: { click: (event) => toggleSize(/** @type {MouseEvent} */ (event), zoom, img) },
      },
      img,
    );
    setChildren(stage, zoom);
  }

  /**
   * @param {MouseEvent} event
   * @param {HTMLElement} zoom
   * @param {HTMLImageElement} img
   */
  function toggleSize(event, zoom, img) {
    const actual = zoom.getAttribute('aria-pressed') !== 'true';
    // A click aims at a point of the image, Enter or Space at its middle
    const aimed = event.target === img && img.clientWidth > 0 && img.clientHeight > 0;
    const across = aimed ? event.offsetX / img.clientWidth : 0.5;
    const down = aimed ? event.offsetY / img.clientHeight : 0.5;
    zoom.setAttribute('aria-pressed', String(actual));
    zoom.title = actual ? ACTUAL_TITLE : FIT_TITLE;
    if (actual) {
      stage.scrollLeft = across * img.naturalWidth - stage.clientWidth / 2;
      stage.scrollTop = down * img.naturalHeight - stage.clientHeight / 2;
    }
  }

  return {
    el: viewer.el,
    /** @param {Dialog|null} dialog */
    update(dialog) {
      viewer.sync(dialog);
    },
  };
}
