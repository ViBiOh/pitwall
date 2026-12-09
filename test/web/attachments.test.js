import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createAttachments } from '../../src/web/js/lib/attachments.js';
import { LIMITS } from './helpers/limits.js';

const MAX_IMAGES = LIMITS.maxImages;

/** @typedef {import('../../src/web/js/lib/attachment-types.js').FileLike} FileLike */

/** @param {string} name */
const png = (name) => ({ name, type: 'image/png', size: 10 });

function setup() {
  /** @type {Set<string>} */
  const live = new Set();
  /** @type {string[]} */
  const created = [];
  /** @type {string[]} */
  const revoked = [];
  const real = createAttachments({
    createUrl: (file) => {
      const url = `blob:${file.name}`;
      created.push(url);
      live.add(url);
      return url;
    },
    revokeUrl: (url) => {
      revoked.push(url);
      live.delete(url);
    },
  });
  const attachments = {
    ...real,
    /**
     * @param {string} draft
     * @param {FileLike[]} files
     * @param {import('../../src/web/js/lib/attachment-types.js').AttachmentLimits} [limits]
     */
    add: (draft, files, limits = LIMITS) => real.add(draft, files, limits),
  };
  return { attachments, live, created, revoked };
}

describe('createAttachments', () => {
  /** @type {ReturnType<typeof setup>} */
  let env;
  beforeEach(() => {
    env = setup();
  });

  it('lists nothing for an unknown draft, always as the same array', () => {
    assert.deepEqual(env.attachments.list('new'), []);
    assert.equal(env.attachments.list('new'), env.attachments.list('other'));
  });

  it('returns the same array until the draft changes', () => {
    env.attachments.add('new', [png('a')]);
    const first = env.attachments.list('new');
    assert.equal(env.attachments.list('new'), first);
    env.attachments.add('new', [png('b')]);
    assert.notEqual(env.attachments.list('new'), first);
    assert.equal(env.created.length, 2);
  });

  it('adds valid files with a fresh key and object URL each', () => {
    const result = env.attachments.add('new', [png('a'), png('b')]);
    assert.deepEqual(result, { added: 2, problem: null });
    const list = env.attachments.list('new');
    assert.deepEqual(
      list.map((item) => item.url),
      ['blob:a', 'blob:b'],
    );
    assert.equal(new Set(list.map((item) => item.key)).size, 2);
  });

  it('keeps drafts apart', () => {
    env.attachments.add('one', [png('a')]);
    env.attachments.add('two', [png('b')]);
    assert.equal(env.attachments.list('one').length, 1);
    assert.equal(env.attachments.list('two')[0].url, 'blob:b');
  });

  it('creates no object URL for a rejected file', () => {
    const result = env.attachments.add('new', [
      { name: 'x.pdf', type: 'application/pdf', size: 10 },
    ]);
    assert.equal(result.added, 0);
    assert.match(String(result.problem), /x\.pdf/);
    assert.deepEqual(env.created, []);
    assert.deepEqual(env.attachments.list('new'), []);
  });

  it('enforces the count across several adds', () => {
    env.attachments.add(
      'new',
      Array.from({ length: MAX_IMAGES - 1 }, (_slot, index) => png(`${index}`)),
    );
    const result = env.attachments.add('new', [png('x'), png('y')]);
    assert.equal(result.added, 1);
    assert.equal(env.attachments.list('new').length, MAX_IMAGES);
    assert.equal(env.created.length, MAX_IMAGES);
  });

  it('revokes the object URL of a removed attachment only', () => {
    env.attachments.add('new', [png('a'), png('b'), png('c')]);
    const [first, , third] = env.attachments.list('new');
    env.attachments.remove('new', [first.key, third.key]);
    assert.deepEqual(env.revoked, ['blob:a', 'blob:c']);
    assert.deepEqual([...env.live], ['blob:b']);
    assert.deepEqual(
      env.attachments.list('new').map((item) => item.url),
      ['blob:b'],
    );
  });

  it('leaves no live object URL once everything is removed', () => {
    env.attachments.add('new', [png('a'), png('b')]);
    env.attachments.remove(
      'new',
      env.attachments.list('new').map((item) => item.key),
    );
    assert.equal(env.live.size, 0);
    assert.deepEqual(env.attachments.list('new'), []);
  });

  it('ignores unknown keys and keeps the list identity', () => {
    env.attachments.add('new', [png('a')]);
    const before = env.attachments.list('new');
    env.attachments.remove('new', ['nope']);
    env.attachments.remove('other', ['nope']);
    assert.equal(env.attachments.list('new'), before);
    assert.deepEqual(env.revoked, []);
  });

  it('frees room for new files after a removal', () => {
    env.attachments.add(
      'new',
      Array.from({ length: MAX_IMAGES }, (_slot, index) => png(`${index}`)),
    );
    env.attachments.remove('new', [env.attachments.list('new')[0].key]);
    assert.equal(env.attachments.add('new', [png('late')]).added, 1);
  });

  describe('draft lifecycle', () => {
    it('release revokes every object URL of the draft and keeps the files', () => {
      env.attachments.add('one', [png('a'), png('b')]);
      env.attachments.list('one');
      env.attachments.release('one');
      assert.deepEqual(env.revoked, ['blob:a', 'blob:b']);
      assert.equal(env.live.size, 0);
    });

    it('lists the released draft again with fresh object URLs and the same keys', () => {
      env.attachments.add('one', [png('a')]);
      const before = env.attachments.list('one');
      env.attachments.release('one');
      const after = env.attachments.list('one');
      assert.deepEqual(
        after.map((item) => item.key),
        before.map((item) => item.key),
      );
      assert.notEqual(after, before);
      assert.deepEqual([...env.live], ['blob:a']);
      assert.deepEqual(env.created, ['blob:a', 'blob:a']);
    });

    it('release leaves other drafts alone and is safe on an unknown draft', () => {
      env.attachments.add('one', [png('a')]);
      env.attachments.add('two', [png('b')]);
      env.attachments.list('one');
      env.attachments.list('two');
      env.attachments.release('one');
      env.attachments.release('missing');
      assert.deepEqual([...env.live], ['blob:b']);
    });

    it('clear drops the files too and revokes what is shown', () => {
      env.attachments.add('one', [png('a'), png('b')]);
      env.attachments.list('one');
      env.attachments.clear('one');
      assert.equal(env.live.size, 0);
      assert.deepEqual(env.attachments.list('one'), []);
      assert.equal(env.created.length, 2);
    });

    it('clear on a released draft creates and revokes nothing more', () => {
      env.attachments.add('one', [png('a')]);
      env.attachments.list('one');
      env.attachments.release('one');
      env.attachments.clear('one');
      assert.deepEqual(env.attachments.list('one'), []);
      assert.deepEqual(env.created, ['blob:a']);
      assert.deepEqual(env.revoked, ['blob:a']);
    });

    it('removing from a released draft revokes nothing and frees room', () => {
      env.attachments.add('one', [png('a'), png('b')]);
      const [first] = env.attachments.list('one');
      env.attachments.release('one');
      env.attachments.remove('one', [first.key]);
      assert.deepEqual(env.revoked, ['blob:a', 'blob:b']);
      assert.deepEqual(
        env.attachments.list('one').map((item) => item.url),
        ['blob:b'],
      );
    });

    it('never leaves a live object URL after clearing every draft', () => {
      for (const draft of ['one', 'two', 'three']) {
        env.attachments.add(draft, [png(draft)]);
        env.attachments.list(draft);
      }
      env.attachments.release('two');
      for (const draft of ['one', 'two', 'three']) {
        env.attachments.clear(draft);
      }
      assert.equal(env.live.size, 0);
    });
  });
});
