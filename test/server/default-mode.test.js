import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveDefaultMode } from '../../src/server/default-mode.js';
import { createFakeAgent } from '../helpers/fake-agent.js';

/** @typedef {import('../../src/protocol.js').PermissionMode} PermissionMode */

const withMode = (/** @type {unknown} */ defaultMode) => ({
  permissions: { defaultMode, allow: ['Bash(secret-command:*)'] },
});

/** @param {Parameters<typeof createFakeAgent>[0]} agentOptions */
function setup(agentOptions) {
  const fake = createFakeAgent(agentOptions);
  /** @type {string[]} */
  const infos = [];
  /** @type {string[]} */
  const warnings = [];
  const log = {
    info: (/** @type {string} */ message) => infos.push(message),
    warn: (/** @type {string} */ message) => warnings.push(message),
  };
  return { ...fake, infos, warnings, log };
}

test('the default mode follows the flag, then the settings, and is auto otherwise', async () => {
  /** @type {Record<string, {flag: PermissionMode | null, settings: Record<string, unknown>, allowBypass: boolean, expected: PermissionMode}>} */
  const cases = {
    'flag without settings': { flag: 'plan', settings: {}, allowBypass: false, expected: 'plan' },
    'flag over the settings': {
      flag: 'dontAsk',
      settings: withMode('plan'),
      allowBypass: false,
      expected: 'dontAsk',
    },
    'explicit bypass flag': {
      flag: 'bypassPermissions',
      settings: {},
      allowBypass: true,
      expected: 'bypassPermissions',
    },
    'no settings': { flag: null, settings: {}, allowBypass: false, expected: 'auto' },
    default: { flag: null, settings: withMode('default'), allowBypass: false, expected: 'default' },
    acceptEdits: {
      flag: null,
      settings: withMode('acceptEdits'),
      allowBypass: false,
      expected: 'acceptEdits',
    },
    plan: { flag: null, settings: withMode('plan'), allowBypass: false, expected: 'plan' },
    auto: { flag: null, settings: withMode('auto'), allowBypass: false, expected: 'auto' },
    dontAsk: { flag: null, settings: withMode('dontAsk'), allowBypass: false, expected: 'dontAsk' },
    'bypass when allowed': {
      flag: null,
      settings: withMode('bypassPermissions'),
      allowBypass: true,
      expected: 'bypassPermissions',
    },
    'no default mode': {
      flag: null,
      settings: { permissions: { allow: [] } },
      allowBypass: false,
      expected: 'auto',
    },
    'no permissions': {
      flag: null,
      settings: { model: 'opus' },
      allowBypass: false,
      expected: 'auto',
    },
  };
  for (const [name, { flag, settings, allowBypass, expected }] of Object.entries(cases)) {
    const { agent, warnings, log } = setup({ settings });
    const mode = await resolveDefaultMode({ flag, allowBypass, cwd: '/work', agent, log });
    assert.equal(mode, expected, name);
    assert.deepEqual(warnings, [], name);
  }
});

test('the settings are resolved for the default directory with all three sources', async () => {
  const { agent, settingsCalls, log } = setup({ settings: withMode('plan') });
  await resolveDefaultMode({ flag: null, allowBypass: false, cwd: '/work/app', agent, log });
  assert.deepEqual(settingsCalls, [
    { cwd: '/work/app', settingSources: ['user', 'project', 'local'] },
  ]);
});

test('an explicit flag never reads the settings', async () => {
  const { agent, settingsCalls, log } = setup({ settingsError: new Error('unused') });
  await resolveDefaultMode({ flag: 'plan', allowBypass: false, cwd: '/work', agent, log });
  assert.deepEqual(settingsCalls, []);
});

test('the escalation filter of the SDK decides what the settings may ask for', async () => {
  const { agent, log } = setup({ settings: withMode('bypassPermissions') });
  agent.filterEscalatingDefaultMode = () => ({ permissions: {} });
  const mode = await resolveDefaultMode({
    flag: null,
    allowBypass: true,
    cwd: '/work',
    agent,
    log,
  });
  assert.equal(mode, 'auto');
});

test('a mode dropped from the project file leaves the user setting in force', async () => {
  const cases = {
    'user mode': { user: 'plan', expected: 'plan' },
    'no user mode': { user: undefined, expected: 'auto' },
  };
  for (const [name, { user, expected }] of Object.entries(cases)) {
    const { agent, settingsCalls, log } = setup({
      settings: (/** @type {{settingSources: string[]}} */ options) =>
        options.settingSources.includes('project')
          ? withMode('bypassPermissions')
          : { permissions: { defaultMode: user } },
    });
    agent.filterEscalatingDefaultMode = (resolved) =>
      resolved.effective.permissions?.defaultMode === 'bypassPermissions'
        ? { permissions: {} }
        : resolved.effective;
    const mode = await resolveDefaultMode({
      flag: null,
      allowBypass: true,
      cwd: '/work',
      agent,
      log,
    });
    assert.equal(mode, expected, name);
    assert.deepEqual(
      settingsCalls.map((call) => call.settingSources),
      [
        ['user', 'project', 'local'],
        ['user', 'local'],
      ],
      name,
    );
  }
});

test('an unusable setting falls back to auto with one warning that leaks nothing else', async () => {
  const cases = {
    'bypass without --allow-bypass': [
      withMode('bypassPermissions'),
      /is bypassPermissions; using auto without --allow-bypass/,
    ],
    'unknown mode': [withMode('yolo'), /unknown mode/],
    'mode that is not a string': [withMode(7), /unknown mode/],
    'mode that is an object': [withMode({ a: 1 }), /unknown mode/],
  };
  for (const [name, [settings, pattern]] of Object.entries(cases)) {
    const { agent, warnings, log } = setup({ settings });
    const mode = await resolveDefaultMode({
      flag: null,
      allowBypass: false,
      cwd: '/work',
      agent,
      log,
    });
    assert.equal(mode, 'auto', name);
    assert.equal(warnings.length, 1, name);
    assert.match(warnings[0], /** @type {RegExp} */ (pattern), name);
    assert.equal(warnings[0].includes('secret-command'), false, name);
  }
});

test('settings that cannot be read fall back to auto with one warning', async () => {
  const { agent, warnings, log } = setup({ settingsError: new Error('managed policy unreadable') });
  const mode = await resolveDefaultMode({
    flag: null,
    allowBypass: true,
    cwd: '/work',
    agent,
    log,
  });
  assert.equal(mode, 'auto');
  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /could not read the Claude Code settings \(managed policy unreadable\); using auto/,
  );
});

test('settings without an object shape fall back to auto', async () => {
  for (const settings of [{ permissions: null }, { permissions: 'x' }, {}]) {
    const { agent, log } = setup({ settings });
    const mode = await resolveDefaultMode({
      flag: null,
      allowBypass: false,
      cwd: '/work',
      agent,
      log,
    });
    assert.equal(mode, 'auto', JSON.stringify(settings));
  }
});
