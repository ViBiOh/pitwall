import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_CWD_CHARS } from '../../src/server/constants.js';
import { startTestApp } from '../helpers/app.js';
import { createFakeAgent } from '../helpers/fake-agent.js';
import { makeTmpDir } from '../helpers/tmp.js';

const UUID_A = '0000000a-0000-4000-8000-000000000000';
const UUID_B = '0000000b-0000-4000-8000-000000000000';
const UUID_OUT = '0000000c-0000-4000-8000-000000000000';

/**
 * @param {import('node:test').TestContext} t
 * @param {{favorites?: string[]}} [options] favorite directory names under the root
 */
async function start(t, { favorites = [] } = {}) {
  const dir = await makeTmpDir(t);
  const outside = await makeTmpDir(t);
  const alpha = join(dir, 'alpha');
  const beta = join(dir, 'beta');
  await mkdir(alpha);
  await mkdir(beta);
  await mkdir(join(dir, 'fav'));
  await writeFile(join(dir, 'file.txt'), '');
  await symlink(outside, join(dir, 'escape'));
  const past = [
    { sessionId: UUID_A, summary: 'in alpha', lastModified: 30, cwd: alpha },
    { sessionId: UUID_B, summary: 'in beta', lastModified: 20, cwd: beta },
    { sessionId: UUID_OUT, summary: 'elsewhere', lastModified: 10, cwd: outside },
  ];
  const fake = createFakeAgent({ past, messages: { [UUID_A]: [], [UUID_OUT]: [] } });
  const app = await startTestApp(t, {
    agent: fake.agent,
    dir,
    config: {
      favorites: favorites.map((name) => ({ label: name, path: join(dir, name) })),
    },
  });
  return { ...fake, ...app, dir, outside, alpha, beta };
}

test('info lists the root, the default directory, favorites and recent projects', async (t) => {
  const ctx = await start(t, { favorites: ['fav'] });
  const { json } = await ctx.call({ path: '/api/info' });
  assert.equal(json.root, ctx.dir);
  assert.equal(json.defaultCwd, ctx.dir);
  assert.deepEqual(json.favorites, [{ label: 'fav', path: join(ctx.dir, 'fav') }]);
  assert.deepEqual(json.projects, [ctx.alpha, ctx.beta]);
  assert.equal(json.host, 'test-host');
  assert.equal(json.name, 'test-name');
});

test('a favorite is not repeated among the recent projects', async (t) => {
  const ctx = await start(t, { favorites: ['alpha'] });
  const { json } = await ctx.call({ path: '/api/info' });
  assert.deepEqual(json.projects, [ctx.beta]);
});

test('a new session can start in any directory inside the root', async (t) => {
  const ctx = await start(t);
  const created = await ctx.call({
    method: 'POST',
    path: '/api/sessions',
    json: { cwd: ctx.alpha },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.session.cwd, ctx.alpha);
  assert.equal(ctx.queries[0].options.cwd, ctx.alpha);
  const listed = await ctx.call({ path: '/api/sessions' });
  assert.equal(listed.json.sessions[0].cwd, ctx.alpha);
  const fallback = await ctx.call({ method: 'POST', path: '/api/sessions', json: {} });
  assert.equal(fallback.json.session.cwd, ctx.dir);
});

test('a bad cwd is a 400 and starts nothing', async (t) => {
  const ctx = await start(t);
  const cases = {
    outside: { cwd: ctx.outside },
    'symlink out of the root': { cwd: join(ctx.dir, 'escape') },
    'dot dot': { cwd: join(ctx.dir, '..') },
    file: { cwd: join(ctx.dir, 'file.txt') },
    missing: { cwd: join(ctx.dir, 'missing') },
    relative: { cwd: 'alpha' },
    empty: { cwd: '' },
    'not a string': { cwd: 5 },
    'too long': { cwd: `/${'a'.repeat(MAX_CWD_CHARS)}` },
    'with resume': { cwd: ctx.alpha, resume: UUID_A },
  };
  for (const [name, json] of Object.entries(cases)) {
    const created = await ctx.call({ method: 'POST', path: '/api/sessions', json });
    assert.equal(created.status, 400, name);
    assert.equal(created.json.error.code, 'bad_request', name);
  }
  assert.equal(ctx.queries.length, 0);
});

test('history spans the projects inside the root and can be narrowed to one', async (t) => {
  const ctx = await start(t);
  const all = await ctx.call({ path: '/api/history' });
  assert.deepEqual(
    all.json.sessions.map((/** @type {any} */ session) => [session.id, session.cwd]),
    [
      [UUID_A, ctx.alpha],
      [UUID_B, ctx.beta],
    ],
  );
  const one = await ctx.call({ path: `/api/history?cwd=${encodeURIComponent(ctx.beta)}` });
  assert.deepEqual(
    one.json.sessions.map((/** @type {any} */ session) => session.id),
    [UUID_B],
  );
  assert.deepEqual(ctx.listCalls.at(-1), {
    dir: ctx.beta,
    includeWorktrees: false,
    limit: 51,
    offset: 0,
  });
});

test('a bad history cwd is a 400', async (t) => {
  const ctx = await start(t);
  const cases = {
    outside: ctx.outside,
    missing: join(ctx.dir, 'missing'),
    file: join(ctx.dir, 'file.txt'),
    relative: 'alpha',
    empty: '',
  };
  for (const [name, cwd] of Object.entries(cases)) {
    const response = await ctx.call({ path: `/api/history?cwd=${encodeURIComponent(cwd)}` });
    assert.equal(response.status, 400, name);
  }
});

test('sessions outside the root cannot be read or resumed', async (t) => {
  const ctx = await start(t);
  assert.equal((await ctx.call({ path: `/api/history/${UUID_OUT}` })).status, 404);
  const resumed = await ctx.call({
    method: 'POST',
    path: '/api/sessions',
    json: { resume: UUID_OUT },
  });
  assert.equal(resumed.status, 404);
  const inside = await ctx.call({ path: `/api/history/${UUID_A}` });
  assert.equal(inside.json.session.cwd, ctx.alpha);
});

test('a resumed session keeps the directory it was started in', async (t) => {
  const ctx = await start(t);
  const resumed = await ctx.call({
    method: 'POST',
    path: '/api/sessions',
    json: { resume: UUID_A },
  });
  assert.equal(resumed.status, 201);
  assert.equal(resumed.json.session.cwd, ctx.alpha);
  assert.equal(ctx.queries[0].options.cwd, ctx.alpha);
});
