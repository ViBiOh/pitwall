/** @typedef {import('./transcript.js').Transcript} Transcript */

/**
 * @param {Transcript|null} transcript
 * @returns {string[]} the prompts of the session, newest first, a prompt sent twice in a row once
 */
export function promptHistory(transcript) {
  if (transcript === null) {
    return [];
  }
  /** @type {string[]} */
  const prompts = [];
  for (let i = transcript.order.length - 1; i >= 0; i--) {
    const item = transcript.items[transcript.order[i]];
    if (item?.kind === 'user' && item.text.trim() !== '' && prompts.at(-1) !== item.text) {
      prompts.push(item.text);
    }
  }
  return prompts;
}

/**
 * @param {string[]} history newest first
 * @param {number} position the prompt shown, -1 for the empty box
 * @param {1|-1} direction 1 goes back to older prompts, -1 forward to newer ones
 * @returns {{position: number, text: string}|null} null when there is nothing further that way
 */
export function recallStep(history, position, direction) {
  const next = position + direction;
  if (next < -1 || next >= history.length) {
    return null;
  }
  return { position: next, text: next === -1 ? '' : history[next] };
}

/**
 * @typedef {object} RecallKey
 * @property {string} key
 * @property {boolean} defaultPrevented
 * @property {boolean} isComposing
 * @property {boolean} altKey
 * @property {boolean} ctrlKey
 * @property {boolean} metaKey
 * @property {boolean} shiftKey
 */
/**
 * @typedef {object} RecallBox
 * @property {string} value
 * @property {number} selectionStart
 * @property {number} selectionEnd
 * @property {boolean} disabled
 */
/**
 * @typedef {object} RecallState
 * @property {string[]} history newest first
 * @property {number} position
 */

/**
 * Up and Down step through the prompts sent before, like a shell, as long as the box is empty or
 * holds a recalled prompt nobody edited, and the caret sits on the line the key leaves.
 * @param {RecallKey} input
 * @param {RecallBox} box
 * @param {RecallState|null} recall null unless a recalled prompt is shown
 * @param {() => string[]} loadHistory read only when a recall starts
 * @returns {{recall: RecallState|null, text: string}|null} null when the key is not a recall
 */
export function recallFromKey(input, box, recall, loadHistory) {
  if (
    input.defaultPrevented ||
    (input.key !== 'ArrowUp' && input.key !== 'ArrowDown') ||
    input.isComposing ||
    input.altKey ||
    input.ctrlKey ||
    input.metaKey ||
    input.shiftKey ||
    box.disabled
  ) {
    return null;
  }
  const older = input.key === 'ArrowUp';
  if (recall === null && (!older || box.value !== '')) {
    return null;
  }
  const onEdge = older
    ? !box.value.slice(0, box.selectionStart).includes('\n')
    : !box.value.slice(box.selectionEnd).includes('\n');
  if (!onEdge) {
    return null;
  }
  const current = recall ?? { history: loadHistory(), position: -1 };
  const step = recallStep(current.history, current.position, older ? 1 : -1);
  if (step === null) {
    return null;
  }
  return {
    recall: step.position === -1 ? null : { history: current.history, position: step.position },
    text: step.text,
  };
}
