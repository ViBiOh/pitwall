import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { fakeEvent, focused, installDom, one, pause, trackObjectUrls } from './dom.js';
import { overlayContract } from './overlay-contract.js';

installDom();
const { createImageViewer } = await import('../../../src/web/js/ui/image-viewer.js');

/** @typedef {import('../../../src/web/js/lib/state.js').Dialog} Dialog */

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
/** @type {import('../../../src/web/js/lib/attempt.js').Answer<Blob>} */
let answer;
/** @type {(() => void)|null} */
let release;

const stage = () => one(viewer.el, '.image-stage');
const closeButton = () => one(viewer.el, 'button');

/**
 * @param {any} node
 * @param {Record<string, number>} sizes the layout the browser would give it
 */
function measure(node, sizes) {
  for (const [name, value] of Object.entries(sizes)) {
    Object.defineProperty(node, name, { value, configurable: true });
  }
}

beforeEach(() => {
  installDom();
  urls = trackObjectUrls();
  loads = [];
  closed = 0;
  fallbacks = 0;
  answer = { ok: true, value: BLOB };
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
  overlayContract(() => ({
    el: viewer.el,
    panel: one(viewer.el, '.image-viewer'),
    open: async () => {
      viewer.update(DIALOG);
      await pause();
    },
    close: () => viewer.update(null),
    closeRequests: () => closed,
    fallbacks: () => fallbacks,
  }));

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
    answer = { ok: false, message: 'This image is no longer in the transcript.' };
    viewer.update(DIALOG);
    await pause();
    const error = one(stage(), '.error-text');
    assert.equal(error.getAttribute('role'), 'alert');
    assert.equal(error.textContent, 'This image is no longer in the transcript.');
    assert.deepEqual(urls.created, []);
  });

  it('shows the image at its actual size around the clicked point, then fits it again', async () => {
    viewer.update(DIALOG);
    await pause();
    const zoom = one(stage(), 'button.image-zoom');
    const img = one(zoom, 'img');
    measure(img, { clientWidth: 200, clientHeight: 100, naturalWidth: 2000, naturalHeight: 1000 });
    measure(stage(), { clientWidth: 500, clientHeight: 300 });
    const shown = () => [zoom.getAttribute('aria-pressed'), zoom.title];
    assert.deepEqual(shown(), ['false', 'Show at actual size']);

    img.dispatchEvent(fakeEvent('click', { offsetX: 50, offsetY: 25 }));
    assert.deepEqual(shown(), ['true', 'Fit to the window']);
    assert.deepEqual([stage().scrollLeft, stage().scrollTop], [250, 100]);

    zoom.dispatchEvent(fakeEvent('click'));
    assert.deepEqual(shown(), ['false', 'Show at actual size']);
  });

  it('centres the actual size on the middle of the image for a key press', async () => {
    viewer.update(DIALOG);
    await pause();
    const zoom = one(stage(), 'button.image-zoom');
    measure(one(zoom, 'img'), {
      clientWidth: 200,
      clientHeight: 100,
      naturalWidth: 2000,
      naturalHeight: 1000,
    });
    measure(stage(), { clientWidth: 500, clientHeight: 300 });
    zoom.dispatchEvent(fakeEvent('click'));
    assert.deepEqual([stage().scrollLeft, stage().scrollTop], [750, 350]);
  });

  it('opens the next image fitted', async () => {
    viewer.update(DIALOG);
    await pause();
    one(stage(), 'button.image-zoom').dispatchEvent(fakeEvent('click'));
    viewer.update(null);
    viewer.update(DIALOG);
    await pause();
    assert.equal(one(stage(), 'button.image-zoom').getAttribute('aria-pressed'), 'false');
  });

  it('frees the image on close', async () => {
    viewer.update(DIALOG);
    await pause();
    viewer.update(null);
    assert.equal(viewer.el.hidden, true);
    assert.deepEqual(urls.revoked, ['blob:test/1']);
    assert.equal(stage().childNodes.length, 0);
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

  it('closes on Close', () => {
    viewer.update(DIALOG);
    closeButton().click();
    assert.equal(closed, 1);
  });

  it('keeps Tab inside the viewer', () => {
    viewer.update(DIALOG);
    const tab = fakeEvent('keydown', { key: 'Tab' });
    one(viewer.el, '.image-viewer').dispatchEvent(tab);
    assert.equal(tab.defaultPrevented, true);
    assert.equal(focused(), closeButton());
  });
});
