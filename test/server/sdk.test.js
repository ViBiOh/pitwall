import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveDefaultMode } from '../../src/server/default-mode.js';
import { makeTmpDir } from '../helpers/tmp.js';

const installed = await import('@anthropic-ai/claude-agent-sdk').then(
  () => true,
  () => false,
);

test('the SDK agent exposes the functions the server uses', { skip: !installed }, async () => {
  const { createSdkAgent } = await import('../../src/server/sdk.js');
  const agent = createSdkAgent();
  for (const name of /** @type {const} */ ([
    'query',
    'listSessions',
    'getSessionInfo',
    'getSessionMessages',
    'resolveSettings',
    'filterEscalatingDefaultMode',
  ])) {
    assert.equal(typeof agent[name], 'function', name);
  }
});

test(
  'a query reports what the SDK offers and reads the plan usage',
  { skip: !installed },
  async () => {
    const { withCapabilities } = await import('../../src/server/sdk.js');
    const usage = { five_hour: null };
    /** @type {unknown[]} */
    const asked = [];
    /** @type {string[]} */
    const sentNow = [];
    const experimental = async (/** @type {unknown} */ options) => {
      asked.push(options);
      return usage;
    };
    /** @type {Record<string, {raw: object, canRename: boolean, canSendNow: boolean, usage: unknown}>} */
    const cases = {
      'every control request': {
        raw: {
          renameSession: async () => {},
          sendQueuedNow: async (/** @type {string} */ uuid) => {
            sentNow.push(uuid);
          },
          usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: experimental,
        },
        canRename: true,
        canSendNow: true,
        usage,
      },
      'none of them': { raw: {}, canRename: false, canSendNow: false, usage: null },
    };
    for (const [name, { raw, canRename, canSendNow, usage: want }] of Object.entries(cases)) {
      const wrapped = withCapabilities(/** @type {any} */ (raw));
      assert.equal(wrapped.canRename, canRename, name);
      assert.equal(wrapped.canSendNow, canSendNow, name);
      await wrapped.sendNow('message');
      assert.equal(await wrapped.readUsage({ skipBehaviors: true }), want, name);
    }
    assert.deepEqual(asked, [{ skipBehaviors: true }]);
    assert.deepEqual(sentNow, ['message']);
  },
);

/**
 * @param {import('node:test').TestContext} t
 * @param {{user?: object, project?: object}} files
 */
async function settingsHome(t, { user, project }) {
  const home = await makeTmpDir(t);
  const repo = await makeTmpDir(t);
  await mkdir(join(home, '.claude'));
  await mkdir(join(repo, '.claude'));
  if (user) {
    await writeFile(join(home, '.claude', 'settings.json'), JSON.stringify(user));
  }
  if (project) {
    await writeFile(join(repo, '.claude', 'settings.json'), JSON.stringify(project));
  }
  const before = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = join(home, '.claude');
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });
  return { home, repo };
}

test(
  'the real SDK settings give the default mode the way the terminal gets it',
  { skip: !installed },
  async (t) => {
    const { createSdkAgent } = await import('../../src/server/sdk.js');
    const agent = createSdkAgent();
    const log = { info: () => {}, warn: () => assert.fail('unexpected warning') };
    const asked = { permissions: { defaultMode: 'bypassPermissions' } };
    /** @type {Record<string, {files: {user?: object, project?: object}, expected: string}>} */
    const cases = {
      'user setting': {
        files: { user: { permissions: { defaultMode: 'plan' } } },
        expected: 'plan',
      },
      'escalation from the project only': { files: { project: asked }, expected: 'auto' },
      'user setting over a project escalation': {
        files: { user: { permissions: { defaultMode: 'plan' } }, project: asked },
        expected: 'plan',
      },
      'nothing set': { files: {}, expected: 'auto' },
    };
    for (const [name, { files, expected }] of Object.entries(cases)) {
      const { repo } = await settingsHome(t, files);
      const managed = (await agent.resolveSettings({ cwd: repo })).sources.some(
        (source) => source.source === 'managed' && source.settings.permissions?.defaultMode,
      );
      if (managed) {
        t.skip('this machine has a managed default permission mode');
        return;
      }
      const mode = await resolveDefaultMode({
        flag: null,
        allowBypass: true,
        cwd: repo,
        agent,
        log,
      });
      assert.equal(mode, expected, name);
    }
  },
);
