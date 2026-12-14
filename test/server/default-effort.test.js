import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveDefaultEffort } from '../../src/server/default-effort.js';
import { createRecordingLogger } from '../helpers/app.js';
import { createFakeAgent } from '../helpers/fake-agent.js';

test('the default effort follows the flag, then the settings, and is medium otherwise', async () => {
  /** @type {Record<string, {flag?: import('../../src/protocol.js').EffortLevel, settings?: Record<string, unknown>, settingsError?: Error, expected: string, warned: boolean}>} */
  const cases = {
    'the flag wins over the settings': {
      flag: 'max',
      settings: { effortLevel: 'medium' },
      expected: 'max',
      warned: false,
    },
    'a level in the settings': {
      settings: { effortLevel: 'xhigh' },
      expected: 'xhigh',
      warned: false,
    },
    'no level in the settings': { settings: { model: 'opus' }, expected: 'medium', warned: false },
    'an unknown level': { settings: { effortLevel: 'turbo' }, expected: 'medium', warned: true },
    'unreadable settings': {
      settingsError: new Error('unreadable'),
      expected: 'medium',
      warned: true,
    },
  };
  for (const [name, { flag, settings, settingsError, expected, warned }] of Object.entries(cases)) {
    const { agent } = createFakeAgent({ settings, settingsError });
    const { log, lines } = createRecordingLogger();
    assert.equal(
      await resolveDefaultEffort({ flag: flag ?? null, cwd: '/work', agent, log }),
      expected,
      name,
    );
    assert.equal(
      lines.some((line) => line.startsWith('warn ')),
      warned,
      name,
    );
  }
});

test('the settings are resolved for the default directory with all three sources', async () => {
  const { agent, settingsCalls } = createFakeAgent({ settings: { effortLevel: 'low' } });
  await resolveDefaultEffort({
    flag: null,
    cwd: '/work',
    agent,
    log: createRecordingLogger().log,
  });
  assert.deepEqual(settingsCalls, [{ cwd: '/work', settingSources: ['user', 'project', 'local'] }]);
});
