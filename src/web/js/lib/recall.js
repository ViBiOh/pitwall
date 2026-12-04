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
