import { BYTE_ORDER_MARK } from '../constants.js';
/** @typedef {{event: string, data: string, id: string}} SseFrame */

/**
 * @param {(frame: SseFrame) => void} onFrame
 * @returns {{push: (text: string) => void, end: () => void}}
 */
export function createSseParser(onFrame) {
  let buffer = '';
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

  /** @param {boolean} final */
  function drain(final) {
    let start = 0;
    for (let i = 0; i < buffer.length; i++) {
      const char = buffer[i];
      if (char !== '\n' && char !== '\r') {
        continue;
      }
      if (char === '\r' && i === buffer.length - 1 && !final) {
        break;
      }
      processLine(buffer.slice(start, i));
      if (char === '\r' && buffer[i + 1] === '\n') {
        i++;
      }
      start = i + 1;
    }
    buffer = buffer.slice(start);
  }

  return {
    push(text) {
      if (!started && text.length > 0) {
        started = true;
        if (text.charCodeAt(0) === BYTE_ORDER_MARK) {
          text = text.slice(1);
        }
      }
      buffer += text;
      drain(false);
    },
    end() {
      drain(true);
      buffer = '';
      dataLines = [];
      eventName = '';
    },
  };
}
