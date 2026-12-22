import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MARKDOWN_MAX_SPAN } from '../../src/web/js/constants.js';
import { splitWritten } from '../../src/web/js/lib/markdown-written.js';

describe('splitWritten', () => {
  it('picks out fenced blocks, code spans and links, and keeps the rest as typed', () => {
    /** @type {Record<string, [string, import('../../src/web/js/lib/markdown-written.js').WrittenPart[]]>} */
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
