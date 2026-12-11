import { BYTE_ORDER_MARK } from '../constants.js';
/** @typedef {{event: string, data: string, id: string}} SseFrame */

/**
 * @param {(frame: SseFrame) => void} onFrame
 * @returns {{push: (text: string) => void, end: () => void}}
 */
export function createSseParser(onFrame) {
  let partial = '';
  let pendingReturn = false;
  let started = false;
  let lastId = '';
  let eventName = '';
  /** @type {string[]} */
  let dataLines = [];

  function dispatch() {
    if (dataLines.length > 0) {
      onFrame({ event: eventName || 'message', data: dataLines.join('\n'), id: lastId });
    }
    eventName = '';
    dataLines = [];
  }

  /** @param {string} line */
  function processLine(line) {
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) {
      return;
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    if (field === 'event') {
      eventName = value;
    } else if (field === 'data') {
      dataLines.push(value);
    } else if (field === 'id' && !value.includes('\0')) {
      lastId = value;
    }
  }

  function takeLine() {
    const line = partial;
    partial = '';
    return line;
  }

  return {
    push(text) {
      if (!started && text.length > 0) {
        started = true;
        if (text.charCodeAt(0) === BYTE_ORDER_MARK) {
          text = text.slice(1);
        }
      }
      if (text.length === 0) {
        return;
      }
      let start = 0;
      if (pendingReturn) {
        pendingReturn = false;
        processLine(takeLine());
        if (text[0] === '\n') {
          start = 1;
        }
      }
      let end = text.length;
      for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (char !== '\n' && char !== '\r') {
          continue;
        }
        if (char === '\r' && i === text.length - 1) {
          pendingReturn = true;
          end = i;
          break;
        }
        processLine(partial + text.slice(start, i));
        partial = '';
        if (char === '\r' && text[i + 1] === '\n') {
          i++;
        }
        start = i + 1;
      }
      // Only the new chunk is scanned, and the pending line is joined without being read, so a
      // long line that arrives in many chunks costs time linear in its length.
      partial += text.slice(start, end);
    },
    end() {
      if (pendingReturn) {
        pendingReturn = false;
        processLine(takeLine());
      }
      partial = '';
      dataLines = [];
      eventName = '';
    },
  };
}
