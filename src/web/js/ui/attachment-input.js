import { pastedFiles } from '../lib/attachment-types.js';

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * @param {EventTarget|null} target
 * @returns {boolean}
 */
function isEditable(target) {
  return (
    target instanceof HTMLElement && (target.isContentEditable || EDITABLE_TAGS.has(target.tagName))
  );
}

/**
 * @param {DragEvent} event
 * @returns {boolean}
 */
function carriesFiles(event) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

/**
 * Pasted and dropped files land on the whole page: a dropped file the page ignores would
 * navigate the tab away from the session.
 * @param {object} deps
 * @param {HTMLTextAreaElement} deps.textarea the only editable that may receive a pasted file
 * @param {() => boolean} deps.canAttach
 * @param {() => string[]} deps.fileExtensions of the text files a paste may carry
 * @param {(files: File[]) => void} deps.onFiles
 * @param {(active: boolean) => void} deps.onDropping
 * @returns {() => void} uninstall
 */
export function installAttachmentInput({
  textarea,
  canAttach,
  fileExtensions,
  onFiles,
  onDropping,
}) {
  let depth = 0;

  /** @param {boolean} active */
  function setDropping(active) {
    if (!active) {
      depth = 0;
    }
    onDropping(active);
  }

  /** @param {ClipboardEvent} event */
  function paste(event) {
    const transfer = event.clipboardData;
    if (!transfer || !canAttach() || (isEditable(event.target) && event.target !== textarea)) {
      return;
    }
    const files = /** @type {File[]} */ (pastedFiles(transfer, fileExtensions()));
    if (files.length === 0) {
      return;
    }
    if (transfer.getData('text/plain') === '') {
      event.preventDefault();
    }
    onFiles(files);
  }

  /** @param {DragEvent} event */
  function dragEnter(event) {
    if (carriesFiles(event) && canAttach()) {
      depth += 1;
      onDropping(true);
    }
  }

  /** @param {DragEvent} event */
  function dragOver(event) {
    if (!carriesFiles(event)) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = canAttach() ? 'copy' : 'none';
    }
  }

  /** @param {DragEvent} event */
  function dragLeave(event) {
    if (carriesFiles(event) && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        onDropping(false);
      }
    }
  }

  /** @param {DragEvent} event */
  function drop(event) {
    if (!carriesFiles(event)) {
      return;
    }
    event.preventDefault();
    setDropping(false);
    if (canAttach() && event.dataTransfer) {
      onFiles(Array.from(event.dataTransfer.files));
    }
  }

  document.addEventListener('paste', paste);
  document.addEventListener('dragenter', dragEnter);
  document.addEventListener('dragover', dragOver);
  document.addEventListener('dragleave', dragLeave);
  document.addEventListener('drop', drop);
  return () => {
    document.removeEventListener('paste', paste);
    document.removeEventListener('dragenter', dragEnter);
    document.removeEventListener('dragover', dragOver);
    document.removeEventListener('dragleave', dragLeave);
    document.removeEventListener('drop', drop);
  };
}
