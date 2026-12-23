import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';

import {
  contextLabel,
  cost,
  duration,
  formatBytes,
  oneLine,
  recentlyActiveMessage,
  relPath,
  relativeTime,
  resumeCommand,
  revealInvisible,
  safeHref,
  timeLeft,
} from '../../src/web/js/lib/format.js';

/** @param {[number, number][]} ranges */
function codePoints(ranges) {
  return ranges.flatMap(([first, last]) =>
    Array.from({ length: last - first + 1 }, (_slot, offset) => first + offset),
  );
}

describe('revealInvisible', () => {
  const invisible = codePoints([
    [0x200b, 0x200f],
    [0x202a, 0x202e],
    [0x2060, 0x2064],
    [0x2066, 0x2069],
    [0xfeff, 0xfeff],
    [0x2800, 0x2800],
    [0x115f, 0x1160],
    [0x3164, 0x3164],
    [0xffa0, 0xffa0],
  ]);

  for (const point of invisible) {
    const hex = point.toString(16).toUpperCase().padStart(4, '0');
    it(`reveals U+${hex}`, () => {
      assert.equal(revealInvisible(`a${String.fromCodePoint(point)}b`), `a⟨U+${hex}⟩b`);
    });
  }

  it('leaves visible text alone', () => {
    assert.equal(revealInvisible('rm -rf ./tmp ünï'), 'rm -rf ./tmp ünï');
  });

  const tags = (/** @type {string} */ word) =>
    Array.from(word, (letter) => String.fromCodePoint(0xe0000 + (letter.codePointAt(0) ?? 0))).join(
      '',
    );
  const cancel = '\u{E007F}';

  const ordinary = new Map([
    ['a soft hyphen', 'co\u00ADoperate'],
    ['a keycap', '1\uFE0F\u20E3'],
    ['a pound keycap', '#\uFE0F\u20E3'],
    ['an emoji presentation selector', '\u2764\uFE0F'],
    ['a text presentation selector', '\u2764\uFE0E'],
    ['a family joined by ZWJ', '👨\u200D👩\u200D👧'],
    ['a skin tone joined to an object', '👩🏽\u200D💻'],
    ['an emoji with a selector joined to another', '🏳\uFE0F\u200D🌈'],
    ['the flag of England', `🏴${tags('gbeng')}${cancel}`],
    ['a ZWNJ inside a Persian word', 'می\u200Cخواهم'],
    ['a ZWJ inside a Devanagari conjunct', 'क\u094D\u200Dष'],
  ]);
  for (const [name, text] of ordinary) {
    it(`leaves ${name} alone`, () => assert.equal(revealInvisible(text), text));
  }

  const spoofed = new Map([
    ['a selector after a letter', ['a\uFE0F', 'a⟨U+FE0F⟩']],
    ['a selector after a digit without a keycap', ['1\uFE0Fb', '1⟨U+FE0F⟩b']],
    ['a ZWJ between Latin letters', ['rm\u200D-rf', 'rm⟨U+200D⟩-rf']],
    ['a ZWNJ between Latin letters', ['ab\u200Ccd', 'ab⟨U+200C⟩cd']],
    ['a ZWJ between an emoji and a letter', ['👨\u200Da', '👨⟨U+200D⟩a']],
    ['a ZWJ at the start', ['\u200Dabc', '⟨U+200D⟩abc']],
    ['tags that spell text after a letter', [`a${tags('rm')}`, 'a⟨U+E0072⟩⟨U+E006D⟩']],
    ['tags after a flag but never cancelled', [`🏴${tags('gb')}`, '🏴⟨U+E0067⟩⟨U+E0062⟩']],
    [
      'a tag run longer than any flag',
      [`🏴${tags('a'.repeat(9))}${cancel}`, `🏴${'⟨U+E0061⟩'.repeat(9)}⟨U+E007F⟩`],
    ],
    ['a right to left override between emoji', ['👨\u202E👩', '👨⟨U+202E⟩👩']],
    ['an isolate inside a joined emoji', ['👨\u2066\u200D👩', '👨⟨U+2066⟩⟨U+200D⟩👩']],
    ['a ZWJ between emoji and a script joiner base', ['👨\u200Dم', '👨⟨U+200D⟩م']],
  ]);
  for (const [name, [text, want]] of spoofed) {
    it(`reveals ${name}`, () => assert.equal(revealInvisible(text), want));
  }

  it('reveals a long run of tag characters in linear time', { timeout: 5_000 }, () => {
    const run = tags('a'.repeat(64_000));
    assert.equal(revealInvisible(run), '⟨U+E0061⟩'.repeat(64_000));
    assert.equal(revealInvisible(`🏴${run}${cancel}`), `🏴${'⟨U+E0061⟩'.repeat(64_000)}⟨U+E007F⟩`);
  });
});

describe('duration', () => {
  const cases = new Map([
    [250, '250 ms'],
    [1000, '1.0 s'],
    [12340, '12.3 s'],
    [65000, '1m 5s'],
  ]);
  for (const [input, want] of cases) {
    it(`${input} ms`, () => assert.equal(duration(input), want));
  }
});

describe('cost', () => {
  const cases = new Map([
    [0.0012, '$0.0012'],
    [0.5, '$0.50'],
    [12.345, '$12.35'],
  ]);
  for (const [input, want] of cases) {
    it(`${input}`, () => assert.equal(cost(input), want));
  }
});

describe('contextLabel', () => {
  /** @type {Record<string, [import('../../src/protocol.js').ContextUsage, string]>} */
  const cases = {
    'a small session': [
      { percentage: 12, totalTokens: 24_800, maxTokens: 200_000, autoCompact: true },
      '12% of the context used (24.8K of 200K tokens)',
    ],
    'a large window': [
      { percentage: 3, totalTokens: 950, maxTokens: 1_000_000, autoCompact: true },
      '3% of the context used (950 of 1M tokens)',
    ],
  };
  for (const [name, [usage, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(contextLabel(usage), want));
  }
});

describe('relativeTime', () => {
  const now = 10_000_000;
  const cases = new Map([
    [now - 5_000, 'just now'],
    [now - 5 * 60_000, '5m ago'],
    [now - 3 * 3_600_000, '3h ago'],
    [now - 2 * 86_400_000, '2d ago'],
    [now + 5_000, 'just now'],
  ]);
  for (const [timestamp, want] of cases) {
    it(want, () => assert.equal(relativeTime(timestamp, now), want));
  }
});

describe('timeLeft', () => {
  const cases = new Map([
    [1, '1m'],
    [60_000, '1m'],
    [60_001, '2m'],
    [59 * 60_000, '59m'],
    [60 * 60_000, '1h 0m'],
    [129.5 * 60_000, '2h 10m'],
    [24 * 3_600_000, '1d 0h'],
    [(3 * 24 + 4) * 3_600_000 + 59 * 60_000, '3d 4h'],
  ]);
  for (const [millis, expected] of cases) {
    it(`${millis} ms reads ${expected}`, () => {
      assert.equal(timeLeft(millis), expected);
    });
  }
});

describe('relPath', () => {
  const cases = {
    'inside cwd': ['/work/app/src/a.js', '/work/app', 'src/a.js'],
    'cwd itself': ['/work/app', '/work/app', '.'],
    'trailing slash on cwd': ['/work/app/a.js', '/work/app/', 'a.js'],
    'sibling with shared prefix': ['/work/app2/a.js', '/work/app', '/work/app2/a.js'],
    outside: ['/etc/hosts', '/work/app', '/etc/hosts'],
    'empty cwd': ['/a/b', '', '/a/b'],
  };
  for (const [name, [path, cwd, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(relPath(path, cwd), want));
  }
});

describe('oneLine', () => {
  it('collapses whitespace and truncates', () => {
    assert.equal(oneLine('  a \n\n b\tc  '), 'a b c');
    assert.equal(oneLine('abcdefghij', 5), 'abcd…');
  });
});

describe('safeHref', () => {
  const cases = new Map([
    ['https://ok.example/a?b=c', 'https://ok.example/a?b=c'],
    ['http://ok.example', 'http://ok.example'],
    ['javascript:alert(1)', null],
    ['JaVaScRiPt:alert(1)', null],
    ['data:text/html,x', null],
    ['vbscript:x', null],
    ['//evil.com', null],
    ['/relative', null],
    [' https://ok.example', null],
    ['https://ok.example\n', null],
    ['java\tscript:alert(1)', null],
    ['', null],
  ]);
  for (const [input, want] of cases) {
    it(JSON.stringify(input), () => assert.equal(safeHref(input), want));
  }
});

describe('formatBytes', () => {
  const cases = new Map([
    [0, '0 B'],
    [812, '812 B'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [340 * 1024, '340 KB'],
    [1.2 * 1024 * 1024, '1.2 MB'],
    [5 * 1024 * 1024, '5 MB'],
    [27.46 * 1024 * 1024, '27.5 MB'],
  ]);
  for (const [input, want] of cases) {
    it(`${input}`, () => assert.equal(formatBytes(input), want));
  }
});

describe('resumeCommand', () => {
  const SESSION_ID = '0b7e1c2a-4d5e-4f60-8a71-92b3c4d5e6f7';

  /** @type {Record<string, string>} */
  const commands = {
    'Claude Code': 'claude --resume',
    pi: 'pi --session',
  };
  for (const [name, command] of Object.entries(commands)) {
    it(`changes to the directory and resumes the session with the command of ${name}`, () => {
      assert.equal(
        resumeCommand('/work/app', SESSION_ID, command),
        `cd '/work/app' && ${command} ${SESSION_ID}`,
      );
    });
  }

  /** @type {Record<string, string>} */
  const paths = {
    spaces: '/work/my app',
    'a single quote': "/work/it's",
    'quotes in a row': "/work/''\"",
    'shell expansions': '/work/$HOME/`id`/$(id)/*/~',
    'shell operators': '/work/a;b&&c|d>e<f',
    'a backslash': '/work/a\\b',
    'a newline': '/work/a\nb',
    'a leading dash after the slash': '/-rf',
  };
  for (const [name, path] of Object.entries(paths)) {
    it(`gives bash the directory unchanged with ${name}`, () => {
      const command = /** @type {string} */ (resumeCommand(path, SESSION_ID, 'claude --resume'));
      const echoed = execFileSync(
        'bash',
        ['-c', command.replace(/^cd /, 'printf %s ').replace(/ && .*$/s, '')],
        {
          encoding: 'utf8',
        },
      );
      assert.equal(echoed, path);
      assert.ok(command.endsWith(` && claude --resume ${SESSION_ID}`));
    });
  }

  /** @type {Record<string, [string, string]>} */
  const refused = {
    'an id that is not a UUID': ['/work', 'x; rm -rf ~'],
    'a relative directory': ['work', SESSION_ID],
  };
  for (const [name, [cwd, sessionId]] of Object.entries(refused)) {
    it(`refuses ${name}`, () =>
      assert.equal(resumeCommand(cwd, sessionId, 'claude --resume'), null));
  }
});

describe('recentlyActiveMessage', () => {
  it('names no window while the limits are not loaded', () => {
    assert.equal(
      recentlyActiveMessage(null),
      'This session was recently active, maybe in a terminal.',
    );
  });

  /** @type {Record<string, {recentMs: number, window: string}>} */
  const cases = {
    'names the window in minutes': { recentMs: 120_000, window: '2 minutes' },
    'uses the singular for one minute': { recentMs: 60_000, window: '1 minute' },
    'never reads below one minute': { recentMs: 10_000, window: '1 minute' },
  };
  for (const [name, { recentMs, window }] of Object.entries(cases)) {
    it(name, () => {
      assert.equal(
        recentlyActiveMessage(recentMs),
        `This session was active in the last ${window}, maybe in a terminal.`,
      );
    });
  }
});
