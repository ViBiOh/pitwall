const FOCUSABLE = 'button, input, select, textarea, a, summary, [tabindex]';

/**
 * @param {Node} node
 * @returns {boolean}
 */
function tabbable(node) {
  return (
    node instanceof HTMLElement &&
    !node.hasAttribute('disabled') &&
    !node.hidden &&
    node.getAttribute('tabindex') !== '-1' &&
    (node.tagName !== 'A' || node.hasAttribute('href'))
  );
}

/**
 * @param {Element} root
 * @param {KeyboardEvent} event
 */
export function trapTab(root, event) {
  const stops = Array.from(root.querySelectorAll(FOCUSABLE)).filter(tabbable);
  if (stops.length === 0) {
    event.preventDefault();
    return;
  }
  const first = /** @type {HTMLElement} */ (stops[0]);
  const last = /** @type {HTMLElement} */ (stops[stops.length - 1]);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Closes an overlay on a press that both starts and ends on its backdrop, so dragging a text
 * selection out of a dialog and releasing outside it keeps the dialog.
 * @param {HTMLElement} backdrop
 * @param {() => void} onClose
 */
export function closeOnBackdrop(backdrop, onClose) {
  let pressedBackdrop = false;
  backdrop.addEventListener('pointerdown', (event) => {
    pressedBackdrop = event.target === backdrop;
  });
  backdrop.addEventListener('click', (event) => {
    const closing = pressedBackdrop && event.target === backdrop;
    pressedBackdrop = false;
    if (closing) {
      onClose();
    }
  });
}

/**
 * Dismisses a panel on a press outside it. Escape is routed elsewhere.
 * @param {object} deps
 * @param {() => Element[]} deps.panels the elements a press must land outside of, the panel and its trigger
 * @param {() => void} deps.onDismiss
 * @param {boolean} [deps.capture] listen before the page's own handlers, which may stop the event
 */
export function dismissOnOutside({ panels, onDismiss, capture = false }) {
  let armed = false;

  /** @param {Event} event */
  function onPress(event) {
    const { target } = event;
    if (target instanceof Node && !panels().some((panel) => panel.contains(target))) {
      onDismiss();
    }
  }

  return {
    arm() {
      if (!armed) {
        armed = true;
        document.addEventListener('pointerdown', onPress, capture);
      }
    },
    disarm() {
      if (armed) {
        armed = false;
        document.removeEventListener('pointerdown', onPress, capture);
      }
    },
  };
}
