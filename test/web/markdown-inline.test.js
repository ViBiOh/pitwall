import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { splitLinks } from '../../src/web/js/lib/markdown-inline.js';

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
