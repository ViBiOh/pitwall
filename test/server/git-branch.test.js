import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { GIT_FILE_MAX_BYTES } from '../../src/server/constants.js';
import { readGitBranch } from '../../src/server/git-branch.js';
import { makeTmpDir } from '../helpers/tmp.js';

const SHA = '0123456789abcdef0123456789abcdef01234567';

/**
 * @param {string} dir
 * @param {Record<string, string | null>} files a null value makes a directory
 */
async function layout(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) {
      await mkdir(full, { recursive: true });
    } else {
      await mkdir(join(full, '..'), { recursive: true });
      await writeFile(full, content);
    }
  }
}

test('the branch comes from the HEAD of the repository holding the directory', async (t) => {
  /** @type {Record<string, {files: Record<string, string | null>, cwd: string, expected: string | null}>} */
  const cases = {
    'a branch': { files: { '.git/HEAD': 'ref: refs/heads/main\n' }, cwd: '', expected: 'main' },
    'a branch with slashes': {
      files: { '.git/HEAD': 'ref: refs/heads/feat/branch-name\n' },
      cwd: '',
      expected: 'feat/branch-name',
    },
    'a directory below the repository root': {
      files: { '.git/HEAD': 'ref: refs/heads/main\n', 'app/src': null },
      cwd: 'app/src',
      expected: 'main',
    },
    'a detached HEAD': { files: { '.git/HEAD': `${SHA}\n` }, cwd: '', expected: '0123456' },
    'a ref outside the branches': {
      files: { '.git/HEAD': 'ref: refs/remotes/origin/main\n' },
      cwd: '',
      expected: 'refs/remotes/origin/main',
    },
    'a worktree with a relative gitdir': {
      files: {
        'wt/.git': 'gitdir: ../repo/.git/worktrees/wt\n',
        'repo/.git/worktrees/wt/HEAD': 'ref: refs/heads/side\n',
      },
      cwd: 'wt',
      expected: 'side',
    },
    'unprintable characters in the name': {
      files: { '.git/HEAD': 'ref: refs/heads/a\u0007b\n' },
      cwd: '',
      expected: 'a b',
    },
    'a .git file without a gitdir': { files: { '.git': 'nonsense\n' }, cwd: '', expected: null },
    'a HEAD that is neither a ref nor a commit': {
      files: { '.git/HEAD': 'garbage\n' },
      cwd: '',
      expected: null,
    },
    'a HEAD that is a directory': { files: { '.git/HEAD': null }, cwd: '', expected: null },
    'a HEAD over the size limit': {
      files: { '.git/HEAD': `ref: refs/heads/${'x'.repeat(GIT_FILE_MAX_BYTES)}` },
      cwd: '',
      expected: null,
    },
    'a gitdir that does not exist': {
      files: { '.git': 'gitdir: /nonexistent/pitwall/.git\n' },
      cwd: '',
      expected: null,
    },
  };
  for (const [name, { files, cwd, expected }] of Object.entries(cases)) {
    const dir = await makeTmpDir(t);
    await layout(dir, files);
    assert.equal(await readGitBranch(join(dir, cwd)), expected, name);
  }
});

test('a directory that does not exist has no branch', async (t) => {
  const dir = await makeTmpDir(t);
  await layout(dir, { '.git': 'nonsense\n' });
  assert.equal(await readGitBranch(join(dir, 'missing', 'deeper')), null);
});
