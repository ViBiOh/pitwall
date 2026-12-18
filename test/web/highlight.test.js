import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { HIGHLIGHT_MAX_CHARS, HIGHLIGHT_MAX_LINE } from '../../src/web/js/constants.js';
import { highlight, highlightNodes, languageOfPath } from '../../src/web/js/lib/highlight.js';
import { createFakeDoc, textOf } from './helpers/fake-doc.js';

/** @typedef {import('../../src/web/js/lib/highlight.js').Segment} Segment */

/**
 * @param {Segment[]|null} segments
 * @param {string} kind
 * @returns {string[]}
 */
const textsOf = (segments, kind) =>
  (segments ?? []).filter((segment) => segment.kind === kind).map((segment) => segment.text);

describe('highlight', () => {
  it('colours the parts of each bundled language', () => {
    /** @type {Record<string, {lang: string, text: string, want: Record<string, string[]>}>} */
    const cases = {
      bash: {
        lang: 'bash',
        text: 'for f in *.js; do echo "file $f" # note\ndone',
        want: { keyword: ['for', 'in', 'do', 'done'], comment: ['# note'], variable: ['f', '$f'] },
      },
      python: {
        lang: 'python',
        text: 'def run(x=3):\n    return "hi"  # c',
        want: { keyword: ['def', 'return'], function: ['run'], number: ['3'], string: ['"hi"'] },
      },
      typescript: {
        lang: 'ts',
        text: 'const total: number = sum(1);',
        want: { keyword: ['const'], function: ['number', 'sum'], number: ['1'] },
      },
      json: {
        lang: 'json',
        text: '{"a": null, "b": true}',
        want: { variable: ['"a"', '"b"'], number: ['null', 'true'] },
      },
      diff: {
        lang: 'diff',
        text: '@@ -1 +1 @@\n-old\n+new\n same',
        want: { keyword: ['@@ -1 +1 @@'], deleted: ['-old\n'], inserted: ['+new\n'] },
      },
      go: {
        lang: 'go',
        text: 'func main() { fmt.Println("x") }',
        want: { keyword: ['func'], string: ['"x"'] },
      },
      yaml: { lang: 'yaml', text: 'key: 1 # c', want: { keyword: ['key'], comment: ['# c'] } },
      sql: { lang: 'sql', text: 'SELECT 1;', want: { keyword: ['SELECT'], number: ['1'] } },
      markdown: {
        lang: 'markdown',
        text: '# Title\n\nRun `npm ci`, see [docs](https://x.io).\n\n- **one**\n> note',
        want: {
          keyword: [' Title', '`npm ci`'],
          string: ['[docs](https://x.io)'],
          punctuation: ['#', '-', '**', '**', '>'],
        },
      },
    };

    for (const [name, { lang, text, want }] of Object.entries(cases)) {
      const segments = highlight(text, lang);
      for (const [kind, texts] of Object.entries(want)) {
        assert.deepEqual(textsOf(segments, kind), texts, `${name} ${kind}`);
      }
    }
  });

  it('keeps every character, in order, and merges runs of one kind', () => {
    const text = 'x=1 # one\necho "$x" | grep -c y';
    const segments = highlight(text, 'bash') ?? [];
    assert.equal(segments.map((segment) => segment.text).join(''), text);
    for (let i = 1; i < segments.length; i += 1) {
      assert.notEqual(segments[i].kind, segments[i - 1].kind);
    }
  });

  it('knows the fence names Claude writes', () => {
    for (const lang of [
      'sh',
      'shell',
      'zsh',
      'console',
      'Bash',
      'py',
      'python3',
      'js',
      'yml',
      'md',
    ]) {
      assert.notEqual(highlight('echo 1', lang), null, lang);
    }
  });

  it('leaves plain what it cannot or should not colour', () => {
    /** @type {Record<string, {text: string, lang: string}>} */
    const cases = {
      'no language': { text: 'echo 1', lang: '' },
      'an unbundled language': { text: 'fn main() {}', lang: 'rust' },
      'a Prism helper, not a grammar': { text: 'x', lang: 'extend' },
      'an inherited property': { text: 'x', lang: 'constructor' },
      'a line too long for the regexes of the grammar': {
        text: `x = ${'a'.repeat(HIGHLIGHT_MAX_LINE)}`,
        lang: 'js',
      },
      'a block too long to tokenize on every chunk': {
        text: 'a'.repeat(HIGHLIGHT_MAX_CHARS + 1),
        lang: 'bash',
      },
    };

    for (const [name, { text, lang }] of Object.entries(cases)) {
      assert.equal(highlight(text, lang), null, name);
    }
  });
});

describe('highlight cost', () => {
  it(
    'stays within a generous budget on the worst block the guards allow',
    { timeout: 5_000 },
    () => {
      const line = 'ab'.repeat(HIGHLIGHT_MAX_LINE / 2);
      const lines = Array(Math.floor(HIGHLIGHT_MAX_CHARS / (line.length + 1))).fill(line);
      for (const lang of ['js', 'yaml', 'bash', 'markdown']) {
        assert.notEqual(highlight(lines.join('\n'), lang), null, lang);
      }
    },
  );

  it('refuses a line of one repeated character before tokenizing it', () => {
    const start = performance.now();
    for (const lang of ['js', 'yaml']) {
      assert.equal(highlight('-'.repeat(HIGHLIGHT_MAX_CHARS), lang), null);
    }
    assert.ok(performance.now() - start < 200);
  });

  it('colours a long line that fits', () => {
    const text = `const x = '${'a'.repeat(HIGHLIGHT_MAX_LINE - 20)}';`;
    assert.notEqual(highlight(text, 'js'), null);
    assert.notEqual(highlight(`${text}\n${text}`, 'js'), null);
  });
});

describe('languageOfPath', () => {
  it('names the language of the files an edit shows', () => {
    /** @type {Record<string, string>} */
    const cases = {
      '/work/app/src/main.js': 'javascript',
      '/work/app/types.d.ts': 'typescript',
      'scripts/run.SH': 'bash',
      '/home/me/.zshrc': 'bash',
      'tool.py': 'python',
      '/work/app/config.yml': 'yaml',
      '/work/app/README.md': 'markdown',
      'docs/guide.markdown': 'markdown',
      '/work/app/Makefile': '',
      '/work/app.d/notes': '',
      '/usr/local/bin/go': '',
    };

    for (const [path, want] of Object.entries(cases)) {
      assert.equal(languageOfPath(path), want, path);
    }
  });
});

describe('highlightNodes', () => {
  it('wraps the coloured runs in spans and shows hidden characters', () => {
    const nodes = highlightNodes(createFakeDoc(), 'echo "a\u202Eb"', 'bash');
    const spans = nodes.filter((node) => 'tag' in node);
    assert.ok(spans.every((span) => /^syn-/.test(/** @type {any} */ (span).attrs.class)));
    assert.equal(nodes.map(textOf).join(''), 'echo "a⟨U+202E⟩b"');
  });

  it('gives one text node for plain text', () => {
    const nodes = highlightNodes(createFakeDoc(), 'a < b', '');
    assert.deepEqual(nodes, [{ text: 'a < b' }]);
  });
});
