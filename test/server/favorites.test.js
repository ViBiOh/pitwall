import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { MAX_FAVORITES } from '../../src/server/constants.js';
import { loadFavorites } from '../../src/server/favorites.js';
import { createProjectRoot } from '../../src/server/project-root.js';
import { makeTmpDir } from '../helpers/tmp.js';
import { createRecordingLogger } from '../helpers/log.js';

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const home = await makeTmpDir(t);
  const config = join(home, '.config', 'pitwall');
  await mkdir(config, { recursive: true });
  const { log, warnings } = createRecordingLogger();
  return {
    home,
    config,
    warnings,
    /** @param {string[]} lines */
    writeFile: (lines) => writeFile(join(config, 'projects'), lines.join('\n')),
    /** @param {string[]} flags @param {Record<string, string>} [env] */
    load: (flags, env = {}) =>
      loadFavorites({
        flags,
        env: { HOME: home, ...env },
        root: createProjectRoot(home),
        log,
      }),
  };
}

test('the projects file lives under XDG_CONFIG_HOME when it is absolute', async (t) => {
  const xdg = await makeTmpDir(t);
  const cases = {
    default: { env: {}, base: ['.config'] },
    xdg: { env: { XDG_CONFIG_HOME: xdg }, base: null },
    'relative xdg': { env: { XDG_CONFIG_HOME: 'x' }, base: ['.config'] },
    'empty xdg': { env: { XDG_CONFIG_HOME: '' }, base: ['.config'] },
  };
  for (const [name, { env, base }] of Object.entries(cases)) {
    const ctx = await setup(t);
    const dir = base === null ? join(xdg, 'pitwall') : join(ctx.home, ...base, 'pitwall');
    const project = join(ctx.home, name.replaceAll(' ', '-'));
    await mkdir(project);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'projects'), `${project}\n`);
    const favorites = await ctx.load([], env);
    assert.deepEqual(favorites, [{ label: name.replaceAll(' ', '-'), path: project }], name);
  }
});

test('flags come first, then the file, labeled by basename and without duplicates', async (t) => {
  const ctx = await setup(t);
  const [alpha, beta, gamma] = ['alpha', 'beta', 'gamma'].map((name) => join(ctx.home, name));
  await Promise.all([alpha, beta, gamma].map((dir) => mkdir(dir)));
  await symlink(alpha, join(ctx.home, 'alias'));
  await ctx.writeFile([
    '# my projects',
    '',
    `  ${gamma}  `,
    '~/beta',
    `${join(ctx.home, 'alias')}`,
    '   # indented comment',
    `${beta}\r`,
  ]);
  const favorites = await ctx.load([beta, '~/alpha']);
  assert.deepEqual(favorites, [
    { label: 'beta', path: beta },
    { label: 'alpha', path: alpha },
    { label: 'gamma', path: gamma },
  ]);
  assert.deepEqual(ctx.warnings, []);
});

test('flags may be relative to the working directory or start with ~', async (t) => {
  const ctx = await setup(t);
  const project = join(ctx.home, 'rel');
  await mkdir(project);
  const favorites = await ctx.load([relative(process.cwd(), project), '~/rel']);
  assert.deepEqual(favorites, [{ label: 'rel', path: project }]);
});

test('a missing file is fine and the root itself can be a favorite', async (t) => {
  const ctx = await setup(t);
  assert.deepEqual(await ctx.load([]), []);
  const [home] = await ctx.load([ctx.home]);
  assert.equal(home.path, ctx.home);
  assert.equal(home.label.length > 0, true);
});

test('invalid entries are skipped with a warning and never block the others', async (t) => {
  const ctx = await setup(t);
  const outside = await makeTmpDir(t);
  const good = join(ctx.home, 'good');
  await mkdir(good);
  await writeFile(join(ctx.home, 'file'), '');
  await symlink(outside, join(ctx.home, 'escape'));
  await ctx.writeFile([
    'relative/dir',
    join(ctx.home, 'missing'),
    join(ctx.home, 'file'),
    join(ctx.home, 'escape'),
    outside,
    `${ctx.home}-sibling`,
    good,
  ]);
  assert.deepEqual(await ctx.load([]), [{ label: 'good', path: good }]);
  assert.equal(ctx.warnings.length, 6);
  assert.match(ctx.warnings[0], /^skipping favorite relative\/dir: not an absolute path$/);
  for (const warning of ctx.warnings.slice(1)) {
    assert.match(warning, /^skipping favorite \S+: not a directory inside /);
  }
});

test('at most MAX_FAVORITES are kept', async (t) => {
  const ctx = await setup(t);
  const dirs = await Promise.all(
    Array.from({ length: MAX_FAVORITES + 2 }, async (_item, i) => {
      const dir = join(ctx.home, `p${i}`);
      await mkdir(dir);
      return dir;
    }),
  );
  const favorites = await ctx.load(dirs);
  assert.deepEqual(
    favorites.map(({ path }) => path),
    dirs.slice(0, MAX_FAVORITES),
  );
  assert.equal(ctx.warnings.length, 2);
  assert.match(ctx.warnings[0], /at most 20 favorites/);
});

test('a duplicate of a kept favorite is not a cap warning', async (t) => {
  const ctx = await setup(t);
  const dirs = await Promise.all(
    Array.from({ length: MAX_FAVORITES }, async (_item, i) => {
      const dir = join(ctx.home, `p${i}`);
      await mkdir(dir);
      return dir;
    }),
  );
  assert.equal((await ctx.load([...dirs, dirs[0]])).length, MAX_FAVORITES);
  assert.deepEqual(ctx.warnings, []);
});

test('XDG_CONFIG_HOME relocates the file', async (t) => {
  const ctx = await setup(t);
  const project = join(ctx.home, 'moved');
  await mkdir(project);
  const xdg = join(ctx.home, 'xdg');
  await mkdir(join(xdg, 'pitwall'), { recursive: true });
  await writeFile(join(xdg, 'pitwall', 'projects'), `${project}\n`);
  assert.deepEqual(await ctx.load([], { XDG_CONFIG_HOME: xdg }), [
    { label: 'moved', path: project },
  ]);
});
