import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { chromeOf } from '../../src/web/js/lib/chrome.js';
import { nameHue, hostTitle } from '../../src/web/js/lib/host.js';

describe('chromeOf', () => {
  /** @type {Record<string, [Parameters<typeof chromeOf>[0], ReturnType<typeof chromeOf>]>} */
  const cases = {
    'quiet server': [
      { attention: 0, busy: 0, name: 'devbox', sessionTitle: null },
      { title: 'devbox', icon: 'idle' },
    ],
    'session title follows the name': [
      { attention: 0, busy: 0, name: 'devbox', sessionTitle: 'Fix the bug' },
      { title: 'devbox · Fix the bug', icon: 'idle' },
    ],
    'busy sessions get a dot and their own icon': [
      { attention: 0, busy: 2, name: 'devbox', sessionTitle: 'Fix the bug' },
      { title: '● devbox · Fix the bug', icon: 'busy' },
    ],
    'needing the user keeps the badge': [
      { attention: 2, busy: 0, name: 'devbox', sessionTitle: null },
      { title: '(2) devbox', icon: 'alert' },
    ],
    'needing the user wins over busy': [
      { attention: 1, busy: 3, name: 'devbox', sessionTitle: 'Fix' },
      { title: '(1) devbox · Fix', icon: 'alert' },
    ],
    'invisible characters in the name and title are shown': [
      { attention: 0, busy: 0, name: 'dev\u2800box', sessionTitle: 'fix\u202Ethis' },
      { title: 'dev⟨U+2800⟩box · fix⟨U+202E⟩this', icon: 'idle' },
    ],
    'an empty session title is ignored': [
      { attention: 0, busy: 0, name: 'devbox', sessionTitle: '' },
      { title: 'devbox', icon: 'idle' },
    ],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(chromeOf(input), want));
  }
});

describe('nameHue', () => {
  it('is stable and within a full turn', () => {
    for (const name of ['devbox', 'host-1', '', 'é日本']) {
      const hue = nameHue(name);
      assert.equal(nameHue(name), hue);
      assert.ok(Number.isInteger(hue) && hue >= 0 && hue < 360, `${name}: ${hue}`);
    }
  });

  it('tells apart typical server names', () => {
    const hues = new Set(['devbox', 'devbox-2', 'laptop', 'build', 'gpu'].map(nameHue));
    assert.equal(hues.size, 5);
  });
});

describe('hostTitle', () => {
  /** @type {Record<string, [{name: string, host: string}|null, string, string]>} */
  const cases = {
    'a name that differs from the host says where it runs': [
      { name: 'devbox', host: 'ip-10-0-0-7' },
      'devbox',
      'devbox on ip-10-0-0-7',
    ],
    'a name equal to the host is not repeated': [
      { name: 'devbox', host: 'devbox' },
      'devbox',
      'devbox',
    ],
    'without server info the remembered name stands alone': [null, 'devbox', 'devbox'],
    'invisible characters are shown': [
      { name: 'dev\u200Bbox', host: 'host' },
      'dev\u200Bbox',
      'dev⟨U+200B⟩box on host',
    ],
  };
  for (const [name, [info, label, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(hostTitle(info, label), want));
  }
});
