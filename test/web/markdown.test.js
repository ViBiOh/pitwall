import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MARKDOWN_MAX_COLUMNS,
  MARKDOWN_MAX_SPAN,
  MARKDOWN_WORK_BASE,
  MARKDOWN_WORK_PER_CHAR,
} from '../../src/web/js/constants.js';
import { parseMarkdown, splitLinks, splitWritten } from '../../src/web/js/lib/markdown.js';
import { renderMarkdown } from '../../src/web/js/lib/markdown-dom.js';
import { createFakeDoc, elementsOf, textOf } from './helpers/fake-doc.js';

const ALLOWED_TAGS = new Set(
  'h1 h2 h3 h4 h5 h6 p pre code blockquote ul ol li div span table thead tbody tr th td hr strong em del a br'.split(
    ' ',
  ),
);
const ALLOWED_ATTRIBUTES = new Set([
  'class',
  'href',
  'target',
  'rel',
  'start',
  'role',
  'aria-checked',
]);
const INLINE_TYPES = new Set(['text', 'strong', 'em', 'del', 'inlineCode', 'link', 'br']);
const BLOCK_TYPES = new Set(['heading', 'paragraph', 'code', 'blockquote', 'list', 'table', 'hr']);

/**
 * Walks the AST and fails on any node outside the allowlist or any non http(s) link.
 * @param {any} node
 */
function assertSafeAst(node) {
  if (Array.isArray(node)) {
    node.forEach(assertSafeAst);
    return;
  }
  if (node === null || typeof node !== 'object') {
    return;
  }
  if ('type' in node) {
    assert.ok(
      INLINE_TYPES.has(node.type) || BLOCK_TYPES.has(node.type),
      `unexpected node ${node.type}`,
    );
  }
  if (node.type === 'link') {
    assert.match(node.href, /^https?:\/\//);
  }
  Object.values(node).forEach(assertSafeAst);
}

/** @param {string} src */
function render(src) {
  const blocks = parseMarkdown(src);
  assertSafeAst(blocks);
  return renderMarkdown(blocks, createFakeDoc());
}

/**
 * @param {string} src
 * @returns {import('../../src/web/js/lib/markdown.js').Inline[]}
 */
function firstInlines(src) {
  const [block] = parseMarkdown(src);
  assert.equal(block.type, 'paragraph');
  return block.children;
}

describe('markdown XSS safety', () => {
  const neverLinks = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '[x]( javascript:alert(1))',
    '[x](java\tscript:alert(1))',
    '[x](&#106;avascript:alert(1))',
    '[x](data:text/html,<script>alert(1)</script>)',
    '[x](vbscript:msgbox(1))',
    '[x](//evil.com)',
    '[x](/relative)',
    '<javascript:alert(1)>',
    '[![x](javascript:alert(1))](javascript:alert(2))',
  ];

  for (const src of neverLinks) {
    it(`renders ${JSON.stringify(src)} as text`, () => {
      const root = render(src);
      const tags = elementsOf(root).map((element) => element.tag);
      assert.ok(!tags.includes('a'), 'no link');
      assert.ok(!tags.includes('script') && !tags.includes('img'));
      assert.ok(
        textOf(root).includes(src.replace(/\\/g, '')) ||
          src.startsWith('[![') ||
          src.includes('\t'),
      );
    });
  }

  it('keeps the visible source of a rejected link', () => {
    assert.equal(textOf(render('[x](javascript:alert(1))')), '[x](javascript:alert(1))');
  });

  it('renders an image as a link labelled with the alt text', () => {
    const root = render('![x](https://evil/track.png)');
    const tags = elementsOf(root).map((element) => element.tag);
    assert.ok(!tags.includes('img'));
    const [link] = elementsOf(root).filter((element) => element.tag === 'a');
    assert.equal(link.attrs.href, 'https://evil/track.png');
    assert.equal(textOf(link), 'x ↗ evil');
  });

  describe('the destination of a link whose label says something else', () => {
    /** @type {Record<string, [string, string]>} */
    const cases = {
      'a label that is not the address shows the host': [
        '[docs](https://evil.example/login)',
        'docs ↗ evil.example',
      ],
      'a label that borrows another address shows the true host': [
        '[https://github.com](https://evil.example/)',
        'https://github.com ↗ evil.example',
      ],
      'a label that names a host the link does not go to': [
        '[github.com](https://github.com.evil.example/x)',
        'github.com ↗ github.com.evil.example',
      ],
      'the port is part of the host': ['[docs](http://localhost:8080/x)', 'docs ↗ localhost:8080'],
      'a label that is the address needs nothing': [
        '[https://ok.example/a](https://ok.example/a)',
        'https://ok.example/a',
      ],
      'a label that is the host needs nothing': [
        '[Ok.Example](https://ok.example/a)',
        'Ok.Example',
      ],
      'an autolink needs nothing': ['<https://ok.example/a>', 'https://ok.example/a'],
      'a bare address needs nothing': ['see https://ok.example/a', 'see https://ok.example/a'],
      'formatting inside the label does not hide the difference': [
        '[**docs** here](https://evil.example/)',
        'docs here ↗ evil.example',
      ],
    };
    for (const [name, [source, want]] of Object.entries(cases)) {
      it(name, () => {
        assert.equal(textOf(render(source)), want);
      });
    }
  });

  it('keeps a safe link href exactly', () => {
    const [link] = elementsOf(render('[x](https://ok.example/a?b=c)')).filter(
      (element) => element.tag === 'a',
    );
    assert.equal(link.attrs.href, 'https://ok.example/a?b=c');
    assert.equal(link.attrs.target, '_blank');
    assert.equal(link.attrs.rel, 'noopener noreferrer');
  });

  it('uses only allowlisted tags and attributes on a hostile document', () => {
    const hostile = [
      '# <b onmouseover=x>title</b>',
      '- <iframe src=javascript:x>',
      '> <style>*{}</style>',
      '| <a href=x> | b |\n|-|-|\n| <svg onload=x> | 2 |',
      '```html\n<script>alert(1)</script>\n```',
      '**<u>bold</u>** [a](https://ok.example) <https://ok.example/auto>',
    ].join('\n\n');
    const root = render(hostile);
    for (const element of elementsOf(root)) {
      assert.ok(ALLOWED_TAGS.has(element.tag), element.tag);
      for (const name of Object.keys(element.attrs)) {
        assert.ok(ALLOWED_ATTRIBUTES.has(name), name);
      }
    }
  });

  it('nests formatting without producing links from hostile labels', () => {
    const root = render('**[a](javascript:x) _[b](https://ok.example)_**');
    const links = elementsOf(root).filter((element) => element.tag === 'a');
    assert.equal(links.length, 1);
    assert.equal(links[0].attrs.href, 'https://ok.example');
  });

  it('does not nest links inside links', () => {
    const links = elementsOf(render('[a [b](https://one.example)](https://two.example)')).filter(
      (element) => element.tag === 'a',
    );
    for (const link of links) {
      assert.ok(
        !elementsOf(link)
          .slice(1)
          .some((child) => child.tag === 'a'),
      );
    }
  });
});

describe('markdown structure', () => {
  it('parses headings', () => {
    const blocks = parseMarkdown('# One\n\n###### Six\n\n####### not');
    assert.deepEqual(
      blocks.map((block) => block.type === 'heading' && block.level),
      [1, 6, false],
    );
  });

  it('turns single newlines into line breaks', () => {
    assert.deepEqual(
      firstInlines('a\nb').map((node) => node.type),
      ['text', 'br', 'text'],
    );
  });

  it('parses nested and ordered lists with a start number', () => {
    const [list] = parseMarkdown('3. a\n4. b\n   - nested\n5. c');
    assert.equal(list.type, 'list');
    assert.equal(list.ordered, true);
    assert.equal(list.start, 3);
    assert.equal(list.items.length, 3);
    const nested = list.items[1].children.find((child) => child.type === 'list');
    assert.ok(nested);
    assert.equal(nested.items.length, 1);
  });

  it('parses task boxes', () => {
    const [list] = parseMarkdown('- [ ] todo\n- [x] done\n- plain');
    assert.equal(list.type, 'list');
    assert.deepEqual(
      list.items.map((item) => item.checked),
      [false, true, null],
    );
  });

  it('parses tables with alignment', () => {
    const [table] = parseMarkdown('| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n| 4 |');
    assert.equal(table.type, 'table');
    assert.deepEqual(table.align, ['left', 'center', 'right']);
    assert.equal(table.rows.length, 2);
    assert.equal(table.rows[1].length, 3);
  });

  it('keeps fence content verbatim', () => {
    const [code] = parseMarkdown('```js\nconst a = `</code>`;\n```` still\n```');
    assert.equal(code.type, 'code');
    assert.equal(code.lang, 'js');
    assert.equal(code.text, 'const a = `</code>`;\n```` still');
    assert.equal(code.closed, true);
  });

  it('closes an unterminated fence at the end', () => {
    const blocks = parseMarkdown('before\n\n```py\nprint(1)\nmore');
    assert.equal(blocks.length, 2);
    assert.equal(blocks[1].type === 'code' && blocks[1].text, 'print(1)\nmore');
    assert.equal(blocks[1].type === 'code' && blocks[1].closed, false);
  });

  it('parses blockquotes and rules', () => {
    const blocks = parseMarkdown('> quoted\n> text\n\n---\n\n***');
    assert.deepEqual(
      blocks.map((block) => block.type),
      ['blockquote', 'hr', 'hr'],
    );
  });

  /** @type {Record<string, [string, import('../../src/web/js/lib/markdown.js').Inline[]]>} */
  const emphasis = {
    'snake_case_word stays literal': [
      'snake_case_word',
      [{ type: 'text', value: 'snake_case_word' }],
    ],
    'strong with nested emphasis': [
      '**a*b*c**',
      [
        {
          type: 'strong',
          children: [
            { type: 'text', value: 'a' },
            { type: 'em', children: [{ type: 'text', value: 'b' }] },
            { type: 'text', value: 'c' },
          ],
        },
      ],
    ],
    'unmatched star stays literal': ['2 * 3', [{ type: 'text', value: '2 * 3' }]],
    strikethrough: ['~~x~~', [{ type: 'del', children: [{ type: 'text', value: 'x' }] }]],
    'escaped star': ['\\*x\\*', [{ type: 'text', value: '*x*' }]],
    'underscore emphasis at word edges': [
      '_x_',
      [{ type: 'em', children: [{ type: 'text', value: 'x' }] }],
    ],
    'code span wins over emphasis': ['`*x*`', [{ type: 'inlineCode', value: '*x*' }]],
    'double backtick code span': ['`` a`b ``', [{ type: 'inlineCode', value: 'a`b' }]],
  };
  for (const [name, [src, want]] of Object.entries(emphasis)) {
    it(name, () => assert.deepEqual(firstInlines(src), want));
  }

  const links = {
    'inline link with balanced parens': [
      '[w](https://en.wikipedia.org/wiki/A_(b))',
      'https://en.wikipedia.org/wiki/A_(b)',
    ],
    'link with title': ['[x](https://ok.example "title")', 'https://ok.example'],
    autolink: ['<https://ok.example/a>', 'https://ok.example/a'],
    'bare url trims punctuation': ['see https://ok.example/a.', 'https://ok.example/a'],
    'bare url trims unbalanced paren': ['(https://ok.example/a)', 'https://ok.example/a'],
  };
  for (const [name, [src, href]] of Object.entries(links)) {
    it(name, () => {
      const link = firstInlines(src).find((node) => node.type === 'link');
      assert.equal(link?.type === 'link' && link.href, href);
    });
  }

  it('does not link a url glued to a word', () => {
    assert.ok(!firstInlines('xhttps://ok.example').some((node) => node.type === 'link'));
  });

  /**
   * Characters the parser scanned, which it draws from a budget that grows with the input, so
   * the cost is counted instead of timed.
   * @param {string} source
   */
  function workOf(source) {
    const meter = { work: 0, budget: 0, spans: 0 };
    parseMarkdown(source, meter);
    return meter;
  }

  /**
   * Linear parsing gives a ratio of about 4 for 4x the input; quadratic gives about 16.
   * @param {string} unit
   * @param {number} repeats
   */
  function growth(unit, repeats) {
    return workOf(unit.repeat(repeats * 4)).work / Math.max(workOf(unit.repeat(repeats)).work, 1);
  }

  const MAX_GROWTH = 4.5;

  it('scales linearly on ordinary documents', () => {
    const chunk =
      '# Title\n\nSome *text* with `code` and [l](https://a.b) **bold** http://x.y/z.\n\n- one\n- two\n\n';
    const ratio = growth(chunk, 300);
    assert.ok(ratio < MAX_GROWTH, `4x input took ${ratio.toFixed(1)}x`);
  });

  const pathological = [
    '*a ',
    '_a ',
    '[a ',
    '`a ',
    '~~a ',
    '**a ',
    '> ',
    '- ',
    '[a](',
    '![a](',
    '[a](b ',
    '# ',
    '# a #',
    '|-:',
    ' \t',
  ];
  for (const unit of pathological) {
    it(`stays linear on repeated ${JSON.stringify(unit)}`, () => {
      const ratio = growth(unit, 4_000);
      assert.ok(ratio < MAX_GROWTH, `4x input took ${ratio.toFixed(1)}x`);
    });

    it(`never scans more than its budget on repeated ${JSON.stringify(unit)}`, () => {
      const { work, budget, spans } = workOf(unit.repeat(4_000));
      // A scan that starts within budget may run to the end of one span, and no further.
      assert.ok(work <= budget + spans * MARKDOWN_MAX_SPAN, `${work} of ${budget}`);
    });
  }

  it('draws a budget that grows with the length of the text', () => {
    const small = workOf('*a '.repeat(1_000));
    const large = workOf('*a '.repeat(4_000));
    assert.equal(large.budget - small.budget, MARKDOWN_WORK_PER_CHAR * 9_000);
    assert.ok(small.budget >= MARKDOWN_WORK_BASE);
  });

  it(
    'keeps heading and alignment row parsing linear on long whitespace runs',
    {
      timeout: 10_000,
    },
    () => {
      for (const source of [
        `# ${' '.repeat(50_000)}x`,
        `|${'-'.repeat(50_000)}x`,
        `#${' #'.repeat(50_000)}x`,
      ]) {
        assert.doesNotThrow(() => parseMarkdown(source));
      }
    },
  );

  it('renders a table wider than the cap as a paragraph, not as padded cells', () => {
    const width = MARKDOWN_MAX_COLUMNS + 1;
    const header = `|${'a|'.repeat(width)}`;
    const align = `|${'-|'.repeat(width)}`;
    const blocks = parseMarkdown([header, align, ...Array(2_000).fill('|')].join('\n'));
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'paragraph');
    const fits = MARKDOWN_MAX_COLUMNS;
    const table = parseMarkdown(`|${'a|'.repeat(fits)}\n|${'-|'.repeat(fits)}\n|x|`)[0];
    assert.equal(table.type, 'table');
  });

  it('parses blank lines inside a list item in linear time', { timeout: 10_000 }, () => {
    const blocks = parseMarkdown(`- a\n${'\n'.repeat(40_000)}  b`);
    assert.equal(blocks[0].type, 'list');
    const done = parseMarkdown(`- a\n${'\n'.repeat(40_000)}b`);
    assert.deepEqual(
      done.map((block) => block.type),
      ['list', 'paragraph'],
    );
  });

  it('does not leak a meter into later parses', () => {
    const first = { work: 0, budget: 0, spans: 0 };
    parseMarkdown('*a *b', first);
    parseMarkdown('plain');
    assert.ok(first.spans > 0);
    const after = { ...first };
    parseMarkdown('*c *d');
    assert.deepEqual(first, after);
  });

  it('bounds recursion on deeply nested input', () => {
    assert.doesNotThrow(() => parseMarkdown('> '.repeat(500) + 'x'));
    assert.doesNotThrow(() => parseMarkdown('['.repeat(2000) + 'x' + ']'.repeat(2000)));
  });
});

describe('renderMarkdown', () => {
  it('reveals invisible characters in text nodes', () => {
    const root = render('a\u202Eb\u200Bc');
    assert.ok(!textOf(root).includes('\u202E'));
    assert.ok(textOf(root).includes('U+202E'));
  });

  it('renders the documented tag map', () => {
    const root = render(
      '# H\n\ntext\n\n- a\n\n1. b\n\n> q\n\n| a |\n|-|\n| 1 |\n\n---\n\n```js\nx\n```',
    );
    const tags = new Set(elementsOf(root).map((element) => element.tag));
    for (const tag of [
      'h1',
      'p',
      'ul',
      'ol',
      'li',
      'blockquote',
      'table',
      'thead',
      'tbody',
      'th',
      'td',
      'hr',
      'pre',
      'code',
    ]) {
      assert.ok(tags.has(tag), tag);
    }
  });

  it('sets the ordered list start only when it is not 1', () => {
    const [one] = elementsOf(render('1. a')).filter((element) => element.tag === 'ol');
    const [five] = elementsOf(render('5. a')).filter((element) => element.tag === 'ol');
    assert.equal(one.attrs.start, undefined);
    assert.equal(five.attrs.start, '5');
  });

  it('colours a code block in a known language and keeps its text', () => {
    /** @type {Record<string, {source: string, text: string, spans: boolean}>} */
    const cases = {
      'a known language': {
        source: '```bash\necho "hi" # greet\n```',
        text: 'echo "hi" # greet',
        spans: true,
      },
      'an unknown language': {
        source: '```rust\nfn main() {}\n```',
        text: 'fn main() {}',
        spans: false,
      },
      'no language': { source: '```\necho "hi"\n```', text: 'echo "hi"', spans: false },
    };

    for (const [name, { source, text, spans }] of Object.entries(cases)) {
      const [code] = elementsOf(render(source)).filter((element) => element.tag === 'code');
      const classes = elementsOf(code)
        .filter((element) => element.tag === 'span')
        .map((element) => element.attrs.class);
      assert.equal(textOf(code), text, name);
      assert.equal(classes.length > 0, spans, name);
      assert.ok(
        classes.every((value) => value.startsWith('syn-')),
        name,
      );
    }
  });

  it('lets the caller decorate code blocks', () => {
    const doc = createFakeDoc();
    /** @type {string[]} */
    const seen = [];
    renderMarkdown(parseMarkdown('```js\nx\n```'), doc, {
      decorateCode: (_head, code) => seen.push(code.text),
    });
    assert.deepEqual(seen, ['x']);
  });
});

describe('splitLinks', () => {
  it('finds the links a reply would link, and leaves the rest as written', () => {
    const cases = {
      'no link': ['just text', [{ kind: 'text', value: 'just text' }]],
      'a link between words': [
        'see https://example.com/a?b=1 now',
        [
          { kind: 'text', value: 'see ' },
          { kind: 'link', href: 'https://example.com/a?b=1' },
          { kind: 'text', value: ' now' },
        ],
      ],
      'trailing punctuation stays text': [
        'go to http://example.com.',
        [
          { kind: 'text', value: 'go to ' },
          { kind: 'link', href: 'http://example.com' },
          { kind: 'text', value: '.' },
        ],
      ],
      'a closing parenthesis outside the link': [
        '(https://example.com/x)',
        [
          { kind: 'text', value: '(' },
          { kind: 'link', href: 'https://example.com/x' },
          { kind: 'text', value: ')' },
        ],
      ],
      'two links on two lines': [
        'https://a.example\nhttps://b.example',
        [
          { kind: 'link', href: 'https://a.example' },
          { kind: 'text', value: '\n' },
          { kind: 'link', href: 'https://b.example' },
        ],
      ],
      'glued to a word': [
        'xhttps://example.com',
        [{ kind: 'text', value: 'xhttps://example.com' }],
      ],
      'not a web address': [
        'javascript:alert(1) http:',
        [{ kind: 'text', value: 'javascript:alert(1) http:' }],
      ],
    };
    for (const [name, [text, wanted]] of Object.entries(cases)) {
      assert.deepEqual(splitLinks(/** @type {string} */ (text)), wanted, name);
    }
  });
});

describe('splitWritten', () => {
  it('picks out fenced blocks, code spans and links, and keeps the rest as typed', () => {
    /** @type {Record<string, [string, import('../../src/web/js/lib/markdown.js').WrittenPart[]]>} */
    const cases = {
      'plain text': ['just *text*', [{ kind: 'text', value: 'just *text*' }]],
      'a code span': [
        'run `npm test` now',
        [
          { kind: 'text', value: 'run ' },
          { kind: 'code', value: 'npm test' },
          { kind: 'text', value: ' now' },
        ],
      ],
      'a longer run holding a backtick': ['``a ` b``', [{ kind: 'code', value: 'a ` b' }]],
      'a backtick left open': ['it`s fine', [{ kind: 'text', value: 'it`s fine' }]],
      'a link next to a span, never inside it': [
        '`https://a.example` and https://b.example',
        [
          { kind: 'code', value: 'https://a.example' },
          { kind: 'text', value: ' and ' },
          { kind: 'link', href: 'https://b.example' },
        ],
      ],
      'a fenced block between lines, without their line breaks': [
        'try this:\n```bash\nls -la\n```\nthen tell me',
        [
          { kind: 'text', value: 'try this:' },
          { kind: 'block', lang: 'bash', text: 'ls -la' },
          { kind: 'text', value: 'then tell me' },
        ],
      ],
      'a fence left open runs to the end': [
        '```py\nprint(1)',
        [{ kind: 'block', lang: 'py', text: 'print(1)' }],
      ],
      'a three backtick span on one line': [
        'run ```ls``` now',
        [
          { kind: 'text', value: 'run ' },
          { kind: 'code', value: 'ls' },
          { kind: 'text', value: ' now' },
        ],
      ],
      'fences glued to the code after some words': [
        'it failed: ```Domain checks\n  1x https://a.example```\nany idea?',
        [
          { kind: 'text', value: 'it failed: ' },
          { kind: 'block', lang: '', text: 'Domain checks\n  1x https://a.example' },
          { kind: 'text', value: 'any idea?' },
        ],
      ],
      'fences glued to code longer than a reply span': [
        `it failed: \`\`\`${'line\n'.repeat(MARKDOWN_MAX_SPAN)}end\`\`\``,
        [
          { kind: 'text', value: 'it failed: ' },
          { kind: 'block', lang: '', text: `${'line\n'.repeat(MARKDOWN_MAX_SPAN)}end` },
        ],
      ],
      'fences glued to the code at the start of a line': [
        'look:\n```first line\nsecond```',
        [
          { kind: 'text', value: 'look:' },
          { kind: 'block', lang: '', text: 'first line\nsecond' },
        ],
      ],
      'a fenced block pasted after some words': [
        'try ```bash\nls -la\n```\nthen tell me',
        [
          { kind: 'text', value: 'try ' },
          { kind: 'block', lang: 'bash', text: 'ls -la' },
          { kind: 'text', value: 'then tell me' },
        ],
      ],
      'a fenced block without a language pasted after some words': [
        'try ```\nls\n```',
        [
          { kind: 'text', value: 'try ' },
          { kind: 'block', lang: '', text: 'ls' },
        ],
      ],
      'backticks mentioned before a fence': [
        'use ``` to open one:\n```\nls\n```',
        [
          { kind: 'text', value: 'use ``` to open one:' },
          { kind: 'block', lang: '', text: 'ls' },
        ],
      ],
    };

    for (const [name, [text, want]] of Object.entries(cases)) {
      assert.deepEqual(splitWritten(text), want, name);
    }
  });
});
