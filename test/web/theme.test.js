import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { GREETINGS, THEMES, parseTheme, productName } from '../../src/web/js/lib/theme.js';

describe('theme', () => {
  const cases = [
    { raw: 'jarvis', want: 'jarvis' },
    { raw: 'christmas', want: 'christmas' },
    { raw: 'halloween', want: 'halloween' },
    { raw: 'default', want: 'default' },
    { raw: null, want: 'default' },
    { raw: '', want: 'default' },
    { raw: 'JARVIS', want: 'default' },
    { raw: 'neon', want: 'default' },
  ];
  for (const { raw, want } of cases) {
    it(`reads ${JSON.stringify(raw)} as ${want}`, () => {
      assert.equal(parseTheme(raw), want);
    });
  }

  it('names the product after the theme', () => {
    assert.deepEqual(THEMES.map(productName), ['pitwall', 'JARVIS', 'pitwall', 'pitwall']);
  });

  it('greets only in the dressed up themes', () => {
    assert.deepEqual(
      THEMES.map((theme) => GREETINGS[theme] ?? null),
      [
        null,
        'Hello sir, how may I help you today?',
        'Ho ho ho! What shall we build today?',
        'Happy haunting! What shall we conjure up tonight?',
      ],
    );
  });
});
