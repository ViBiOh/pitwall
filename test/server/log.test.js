import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger, logFailure } from '../../src/server/log.js';

const FIXED = Date.parse('2026-11-30T14:00:00.000Z');

test('log lines carry the ISO time, the level and the message', () => {
  /** @type {string[]} */
  const lines = [];
  const log = createLogger({
    debug: true,
    out: { write: (line) => lines.push(line) },
    now: () => FIXED,
  });
  log.info('session 0b7e1c2a created (mode=default)');
  log.warn('w');
  log.error('e');
  log.debug('d');
  assert.deepEqual(lines, [
    '2026-11-30T14:00:00.000Z info session 0b7e1c2a created (mode=default)\n',
    '2026-11-30T14:00:00.000Z warn w\n',
    '2026-11-30T14:00:00.000Z error e\n',
    '2026-11-30T14:00:00.000Z debug d\n',
  ]);
});

test('debug lines are dropped unless debug is on', () => {
  /** @type {string[]} */
  const lines = [];
  createLogger({ out: { write: (line) => lines.push(line) } }).debug('hidden');
  assert.deepEqual(lines, []);
});

test('control characters are escaped, so a message is always exactly one plain line', () => {
  const cases = {
    newline: ['a\nb', 'a\\nb'],
    'carriage return': ['a\rb', 'a\\rb'],
    tab: ['a\tb', 'a\\tb'],
    'terminal escape sequence': ['\u001b[31mred\u001b[0m', '\\x1b[31mred\\x1b[0m'],
    nul: ['a\u0000b', 'a\\x00b'],
    bell: ['a\u0007b', 'a\\x07b'],
    delete: ['a\u007fb', 'a\\x7fb'],
    'C1 control sequence introducer': ['a\u009b31mb', 'a\\x9b31mb'],
    'C1 next line': ['a\u0085b', 'a\\x85b'],
    'forged log line': [
      'ok\n2026-11-30T14:00:00.000Z error forged',
      'ok\\n2026-11-30T14:00:00.000Z error forged',
    ],
    'text that needs nothing': ['café \u{1f600} [x] "q" \\', 'café \u{1f600} [x] "q" \\'],
  };
  for (const [name, [message, expected]] of Object.entries(cases)) {
    /** @type {string[]} */
    const lines = [];
    const log = createLogger({
      debug: true,
      out: { write: (line) => lines.push(line) },
      now: () => FIXED,
    });
    for (const level of /** @type {const} */ (['debug', 'info', 'warn', 'error'])) {
      log[level](message);
    }
    assert.equal(lines.length, 4, name);
    for (const line of lines) {
      assert.match(line, /^2026-11-30T14:00:00\.000Z \w+ /, name);
      assert.equal(line.endsWith(`${expected}\n`), true, name);
      assert.equal(line.indexOf('\n'), line.length - 1, name);
      assert.equal(/\p{Cc}/u.test(line.slice(0, -1)), false, name);
    }
  }
});

test('bidirectional, zero width and line separator characters are made visible', () => {
  const cases = {
    'right to left override': ['a\u202eb', 'a\\u{202e}b'],
    'left to right override': ['a\u202db', 'a\\u{202d}b'],
    'right to left embedding': ['a\u202bb', 'a\\u{202b}b'],
    'pop directional formatting': ['a\u202cb', 'a\\u{202c}b'],
    'right to left isolate': ['a\u2067b', 'a\\u{2067}b'],
    'pop directional isolate': ['a\u2069b', 'a\\u{2069}b'],
    'left to right mark': ['a\u200eb', 'a\\u{200e}b'],
    'right to left mark': ['a\u200fb', 'a\\u{200f}b'],
    'zero width space': ['a\u200bb', 'a\\u{200b}b'],
    'zero width non joiner': ['a\u200cb', 'a\\u{200c}b'],
    'zero width joiner': ['a\u200db', 'a\\u{200d}b'],
    'word joiner': ['a\u2060b', 'a\\u{2060}b'],
    'byte order mark': ['\ufeffa', '\\u{feff}a'],
    'soft hyphen': ['a\u00adb', 'a\\xadb'],
    'line separator': ['a\u2028b', 'a\\u{2028}b'],
    'paragraph separator': ['a\u2029b', 'a\\u{2029}b'],
    'forged line through a line separator': [
      'ok\u20282026-11-30T14:00:00.000Z error forged',
      'ok\\u{2028}2026-11-30T14:00:00.000Z error forged',
    ],
    'several in a row': ['\u202e\u200b\u2028', '\\u{202e}\\u{200b}\\u{2028}'],
    'a name that reads backwards': ['rm \u202egpj.exe', 'rm \\u{202e}gpj.exe'],
    'emoji with a zero width joiner': ['\u{1f468}\u200d\u{1f469}', '\u{1f468}\\u{200d}\u{1f469}'],
  };
  for (const [name, [message, expected]] of Object.entries(cases)) {
    /** @type {string[]} */
    const lines = [];
    createLogger({ out: { write: (line) => lines.push(line) }, now: () => FIXED }).warn(message);
    assert.deepEqual(lines, [`2026-11-30T14:00:00.000Z warn ${expected}\n`], name);
    assert.equal(/[\p{Cf}\p{Zl}\p{Zp}]/u.test(lines[0]), false, name);
  }
});

test('every C1 control is escaped as a byte, below the first code point that needs braces', () => {
  /** @type {string[]} */
  const lines = [];
  const log = createLogger({ out: { write: (line) => lines.push(line) }, now: () => FIXED });
  for (let code = 0x80; code <= 0x9f; code += 1) {
    log.info(`a${String.fromCodePoint(code)}b`);
  }
  assert.equal(lines.length, 0x20);
  for (const [index, line] of lines.entries()) {
    const hex = (0x80 + index).toString(16);
    assert.equal(line.endsWith(` info a\\x${hex}b\n`), true, hex);
  }
});

test('logFailure scrubs the message as an error line and the stack as a debug line', () => {
  /** @type {string[]} */
  const lines = [];
  const log = createLogger({
    debug: true,
    out: { write: (line) => lines.push(line) },
    now: () => FIXED,
  });
  const scrub = (/** @type {string} */ text) => text.replaceAll('hunter2', '[redacted]');
  const err = new Error('login with hunter2 failed');
  logFailure(log, scrub, 'request failed', err);
  logFailure(log, scrub, 'uncaught exception', 'plain text');
  assert.equal(
    lines[0],
    '2026-11-30T14:00:00.000Z error request failed: login with [redacted] failed\n',
  );
  assert.match(lines[1], /^2026-11-30T14:00:00.000Z debug Error: login with \[redacted\] failed/);
  assert.doesNotMatch(lines[1], /hunter2/);
  assert.deepEqual(lines.slice(2), [
    '2026-11-30T14:00:00.000Z error uncaught exception: plain text\n',
    '2026-11-30T14:00:00.000Z debug \n',
  ]);
});
