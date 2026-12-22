import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_WIDTH_STEP,
} from '../constants.js';
import { make } from './dom.js';

/**
 * @param {object} deps
 * @param {(width: number) => void} deps.onResize the width asked for, which the store keeps within its limits
 * @param {() => void} deps.onResizeEnd the width is final, once a drag ends or after a key
 */
export function createResizer({ onResize, onResizeEnd }) {
  let width = SIDEBAR_DEFAULT_WIDTH;
  /** @type {{pointerId: number, startX: number, startWidth: number}|null} */
  let drag = null;
  /** @type {Record<string, number>} */
  const steps = { ArrowLeft: -SIDEBAR_WIDTH_STEP, ArrowRight: SIDEBAR_WIDTH_STEP };
  const handle = make('div', {
    class: 'sidebar-resizer',
    role: 'separator',
    tabindex: '0',
    'aria-label': 'Resize sidebar',
    'aria-orientation': 'vertical',
    'aria-valuemin': String(SIDEBAR_MIN_WIDTH),
    'aria-valuemax': String(SIDEBAR_MAX_WIDTH),
    on: {
      pointerdown: (event) => {
        const pointer = /** @type {PointerEvent} */ (event);
        if (pointer.button !== 0) {
          return;
        }
        handle.setPointerCapture(pointer.pointerId);
        drag = { pointerId: pointer.pointerId, startX: pointer.clientX, startWidth: width };
        handle.classList.add('is-dragging');
      },
      pointermove: (event) => {
        const pointer = /** @type {PointerEvent} */ (event);
        if (drag?.pointerId === pointer.pointerId) {
          onResize(drag.startWidth + pointer.clientX - drag.startX);
        }
      },
      // Follows pointerup and pointercancel alike, since the handle holds the capture
      lostpointercapture: () => {
        if (drag === null) {
          return;
        }
        drag = null;
        handle.classList.remove('is-dragging');
        onResizeEnd();
      },
      keydown: (event) => {
        const { key, altKey, ctrlKey, metaKey } = /** @type {KeyboardEvent} */ (event);
        // Alt with an arrow is the browser's Back and Forward
        if (key in steps && !altKey && !ctrlKey && !metaKey) {
          event.preventDefault();
          onResize(width + steps[key]);
          onResizeEnd();
        }
      },
      dblclick: () => {
        onResize(SIDEBAR_DEFAULT_WIDTH);
        onResizeEnd();
      },
    },
  });

  return {
    el: handle,
    /** @param {number} next */
    update(next) {
      width = next;
      handle.setAttribute('aria-valuenow', String(width));
    },
  };
}
