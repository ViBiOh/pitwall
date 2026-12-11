import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { chromeOf } from '../../src/web/js/lib/chrome.js';
import { hostLocation, hostTitle } from '../../src/web/js/lib/host.js';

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

describe('hostLocation', () => {
  /** @type {Record<string, [{remote: boolean|null, platform: string}|null, string, string|null]>} */
  const cases = {
    'unknown before the server answers': [null, 'macOS', null],
    'the server says remote': [{ remote: true, platform: 'darwin' }, 'macOS', 'remote'],
    'the server says local': [{ remote: false, platform: 'linux' }, 'macOS', 'local'],
    'same system on both sides': [{ remote: null, platform: 'darwin' }, 'macOS', 'local'],
    'Linux server, Mac browser': [{ remote: null, platform: 'linux' }, 'macOS', 'remote'],
    'Linux server, Windows browser': [{ remote: null, platform: 'linux' }, 'Windows', 'remote'],
    'Linux server, Linux user agent': [
      { remote: null, platform: 'linux' },
      'Mozilla/5.0 (X11; Linux x86_64)',
      'local',
    ],
    'Linux server, Android phone': [
      { remote: null, platform: 'linux' },
      'Mozilla/5.0 (Linux; Android 14)',
      'remote',
    ],
    'Mac server, iPad': [
      { remote: null, platform: 'darwin' },
      'Mozilla/5.0 (iPad; CPU OS 17_0)',
      'remote',
    ],
    'Windows server, Windows browser': [{ remote: null, platform: 'win32' }, 'Windows', 'local'],
    'an unknown browser system': [{ remote: null, platform: 'linux' }, 'Chrome OS', 'local'],
  };
  for (const [name, [info, platform, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(hostLocation(info, platform), want));
  }
});

describe('hostTitle', () => {
  /** @type {Record<string, [{name: string, host: string}|null, string, 'local'|'remote'|null, string]>} */
  const cases = {
    'a name that differs from the host says where it runs': [
      { name: 'devbox', host: 'ip-10-0-0-7' },
      'devbox',
      null,
      'devbox on ip-10-0-0-7',
    ],
    'a name equal to the host is not repeated': [
      { name: 'devbox', host: 'devbox' },
      'devbox',
      null,
      'devbox',
    ],
    'without server info the remembered name stands alone': [null, 'devbox', null, 'devbox'],
    'the location follows the name': [
      { name: 'devbox', host: 'ip-10-0-0-7' },
      'devbox',
      'remote',
      'devbox on ip-10-0-0-7, remote',
    ],
    'invisible characters are shown': [
      { name: 'dev\u200Bbox', host: 'host' },
      'dev\u200Bbox',
      null,
      'dev⟨U+200B⟩box on host',
    ],
  };
  for (const [name, [info, label, location, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(hostTitle(info, label, location), want));
  }
});
