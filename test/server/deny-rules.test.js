import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDenyRules, buildSandboxDenyRead } from '../../src/server/deny-rules.js';

const HOME = '/home/dev';
const STATE_ROOT = `${HOME}/.local/state/pitwall`;
const CONFIG_DIR = `${HOME}/.config/pitwall`;

/** @param {Partial<Parameters<typeof buildDenyRules>[0]>} [paths] */
const rulesFor = (paths = {}) =>
  buildDenyRules({
    stateRoot: STATE_ROOT,
    configDir: CONFIG_DIR,
    socketPath: `${STATE_ROOT}/tunnel.sock`,
    home: HOME,
    ...paths,
  });

test('the state directory is closed to every file tool and the config directory to writes', () => {
  const rules = rulesFor();
  for (const tool of ['Read', 'Edit', 'Write', 'NotebookEdit']) {
    assert.ok(rules.includes(`${tool}(/${STATE_ROOT}/**)`), tool);
  }
  for (const tool of ['Edit', 'Write', 'NotebookEdit']) {
    assert.ok(rules.includes(`${tool}(/${CONFIG_DIR}/**)`), tool);
  }
  assert.equal(rules.includes(`Read(/${CONFIG_DIR}/**)`), false);
});

test('Bash rules cover the absolute, tilde and HOME spellings of both directories', () => {
  const rules = rulesFor();
  const spellings = [
    STATE_ROOT,
    '~/.local/state/pitwall',
    '$HOME/.local/state/pitwall',
    '${HOME}/.local/state/pitwall',
    CONFIG_DIR,
    '~/.config/pitwall',
    '$HOME/.config/pitwall',
    '${HOME}/.config/pitwall',
  ];
  for (const spelling of spellings) {
    assert.ok(rules.includes(`Bash(*${spelling}*)`), spelling);
  }
});

test('the commands that mint a login link are denied, but make is not', () => {
  for (const socketPath of [`${STATE_ROOT}/tunnel.sock`, null]) {
    const rules = rulesFor({ socketPath });
    assert.ok(rules.includes('Bash(*pitwall.sh*)'));
    assert.ok(rules.includes('Bash(*bin/pitwall.js*)'));
    assert.equal(
      rules.some((rule) => rule.startsWith('Bash(make')),
      false,
    );
  }
});

test('a socket outside the state directory gets the same protection', () => {
  const cases = {
    'under home': {
      socketPath: `${HOME}/run/tunnel.sock`,
      expected: [
        `Read(/${HOME}/run/tunnel.sock)`,
        `Bash(*${HOME}/run/tunnel.sock*)`,
        'Bash(*~/run/tunnel.sock*)',
        'Bash(*$HOME/run/tunnel.sock*)',
        'Bash(*${HOME}/run/tunnel.sock*)',
      ],
    },
    'outside home': {
      socketPath: '/run/tunnel.sock',
      expected: ['Write(//run/tunnel.sock)', 'Bash(*/run/tunnel.sock*)'],
    },
  };
  for (const [name, { socketPath, expected }] of Object.entries(cases)) {
    const rules = rulesFor({ socketPath });
    for (const rule of expected) {
      assert.ok(rules.includes(rule), `${name}: ${rule}`);
    }
  }
});

test('nothing is added for a socket inside the state directory or for a TCP listener', () => {
  const cases = {
    'inside the state directory': `${STATE_ROOT}/instances/second/tunnel.sock`,
    tcp: null,
  };
  for (const [name, socketPath] of Object.entries(cases)) {
    const rules = rulesFor({ socketPath });
    assert.equal(rules.filter((rule) => rule.includes('.sock')).length, 0, name);
  }
});

test('paths outside the home directory only get their absolute spelling', () => {
  const rules = rulesFor({ stateRoot: '/srv/state', configDir: '/srv/config', socketPath: null });
  assert.deepEqual(
    rules.filter((rule) => rule.startsWith('Bash(')),
    ['Bash(*/srv/state*)', 'Bash(*/srv/config*)', 'Bash(*pitwall.sh*)', 'Bash(*bin/pitwall.js*)'],
  );
});

test('a directory that is the home itself is not given a tilde spelling', () => {
  const rules = rulesFor({ stateRoot: HOME, configDir: '/srv/config', socketPath: null });
  assert.equal(rules.includes(`Bash(*${HOME}*)`), true);
  assert.equal(
    rules.some((rule) => rule.includes('~/')),
    false,
  );
});

test('the sandbox cannot read the state directory nor a socket kept outside it', () => {
  const outside = '/run/user/1000/pitwall.sock';
  /** @type {Record<string, {socketPath: string | null, expected: string[]}>} */
  const cases = {
    'a socket outside the state directory': {
      socketPath: outside,
      expected: [STATE_ROOT, outside],
    },
    'a socket inside the state directory': {
      socketPath: `${STATE_ROOT}/instances/second/tunnel.sock`,
      expected: [STATE_ROOT],
    },
    'a TCP listener': { socketPath: null, expected: [STATE_ROOT] },
  };
  for (const [name, { socketPath, expected }] of Object.entries(cases)) {
    assert.deepEqual(buildSandboxDenyRead({ stateRoot: STATE_ROOT, socketPath }), expected, name);
  }
});
