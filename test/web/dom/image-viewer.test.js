import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { fakeEvent, focused, installDom, one, pause, trackObjectUrls } from './dom.js';

installDom();
const { createImageViewer } = await import('../../../src/web/js/ui/image-viewer.js');

/** @typedef {import('../../../src/web/js/lib/store.js').Dialog} Dialog */

/** @type {Dialog} */
const DIALOG = {
  kind: 'image',
  sessionId: 's-1',
  uuid: 'u-1',
  index: 2,
  label: 'image · PNG · 2 KB',
};
const BLOB = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

/** @type {ReturnType<typeof createImageViewer>} */
let viewer;
/** @type {ReturnType<typeof trackObjectUrls>} */
let urls;
/** @type {string[]} */
let loads;
let closed = 0;
let fallbacks = 0;
/** @type {Blob|string} */
let answer;
/** @type {(() => void)|null} */
let release;

const stage = () => one(viewer.el, '.image-stage');
const closeButton = () => one(viewer.el, 'button');

beforeEach(() => {
  installDom();
  urls = trackObjectUrls();
  loads = [];
  closed = 0;
  fallbacks = 0;
  answer = BLOB;
  release = null;
  viewer = createImageViewer({
    onClose: () => {
      closed += 1;
    },
    onLoad: async (sessionId, uuid, index) => {
      loads.push(`${sessionId} ${uuid} ${index}`);
      if (release !== null) {
        await new Promise((resolve) => {
          release = () => resolve(undefined);
        });
      }
      return answer;
    },
    fallbackFocus: () => {
      fallbacks += 1;
    },
  });
  document.body.append(viewer.el);
});

describe('image viewer', () => {
  it('stays hidden unless an image dialog is open', () => {
    viewer.update(null);
    assert.equal(viewer.el.hidden, true);
    viewer.update({ kind: 'cleanup', cwd: null });
    assert.equal(viewer.el.hidden, true);
    assert.deepEqual(loads, []);
  });

  it('loads the image once, titled by its chip, with focus on Close', async () => {
    viewer.update(DIALOG);
    viewer.update(DIALOG);
    assert.equal(viewer.el.hidden, false);
    assert.equal(one(viewer.el, 'h2').textContent, 'image · PNG · 2 KB');
    assert.equal(focused(), closeButton());
    await pause();
    assert.deepEqual(loads, ['s-1 u-1 2']);
    const img = one(stage(), 'img');
    assert.equal(img.getAttribute('src'), 'blob:test/1');
    assert.equal(img.getAttribute('alt'), 'image · PNG · 2 KB');
  });

  it('says it is loading until the image arrives', async () => {
    release = () => {};
    viewer.update(DIALOG);
    await pause();
    assert.equal(stage().textContent, 'Loading…');
    release();
    await pause();
    assert.equal(stage().querySelector('img') === null, false);
  });

  it('explains why the image could not be read', async () => {
    answer = 'This image is no longer in the transcript.';
    viewer.update(DIALOG);
    await pause();
    const error = one(stage(), '.dialog-error');
    assert.equal(error.getAttribute('role'), 'alert');
    assert.equal(error.textContent, 'This image is no longer in the transcript.');
    assert.deepEqual(urls.created, []);
  });

  it('frees the image and gives focus back on close', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    viewer.update(DIALOG);
    await pause();
    viewer.update(null);
    assert.equal(viewer.el.hidden, true);
    assert.deepEqual(urls.revoked, ['blob:test/1']);
    assert.equal(stage().childNodes.length, 0);
    assert.equal(focused(), opener);
    assert.equal(fallbacks, 0);
  });

  it('focuses the fallback when the opener is gone', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    viewer.update(DIALOG);
    await pause();
    opener.remove();
    viewer.update(null);
    assert.equal(fallbacks, 1);
  });

  it('drops an image that arrives after the viewer closed', async () => {
    release = () => {};
    viewer.update(DIALOG);
    await pause();
    viewer.update(null);
    release();
    await pause();
    assert.deepEqual(urls.created, []);
    assert.equal(stage().childNodes.length, 0);
  });

  it('closes on Close and on a backdrop click', () => {
    viewer.update(DIALOG);
    closeButton().click();
    viewer.el.dispatchEvent(fakeEvent('pointerdown', { target: viewer.el }));
    viewer.el.dispatchEvent(fakeEvent('click', { target: viewer.el }));
    assert.equal(closed, 2);
  });

  it('keeps Tab inside the viewer', () => {
    viewer.update(DIALOG);
    const tab = fakeEvent('keydown', { key: 'Tab' });
    one(viewer.el, '.image-viewer').dispatchEvent(tab);
    assert.equal(tab.defaultPrevented, true);
    assert.equal(focused(), closeButton());
  });
});
