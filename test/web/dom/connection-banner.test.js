import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { all, installDom, one } from './dom.js';
import { INFO, run, sessionState } from './state.js';

installDom();
const { createConnectionBanner } = await import('../../../src/web/js/ui/connection-banner.js');

describe('connection banner', () => {
  it('appears only when the server refused another stream', () => {
    const banner = createConnectionBanner({ onRetry: () => {}, onReload: () => {} });
    for (const connection of /** @type {const} */ (['connecting', 'open', 'reconnecting'])) {
      banner.update(run([{ type: 'connection/changed', value: connection }], sessionState()));
      assert.equal(banner.el.hidden, true, connection);
    }
    banner.update(run([{ type: 'connection/changed', value: 'refused' }], sessionState()));
    assert.equal(banner.el.hidden, false);
    assert.equal(banner.el.textContent, 'Too many tabs open on this serverTry againReload');
    assert.equal(all(banner.el, 'button')[0].hidden, false);
    assert.equal(all(banner.el, 'button')[1].hidden, true);
  });

  it('retries on demand', () => {
    let retries = 0;
    const banner = createConnectionBanner({ onRetry: () => retries++, onReload: () => {} });
    one(banner.el, 'button').click();
    assert.equal(retries, 1);
  });

  it('asks for a reload when the server runs another version of the page', () => {
    let reloads = 0;
    const banner = createConnectionBanner({ onRetry: () => {}, onReload: () => reloads++ });
    const outdated = run(
      [
        { type: 'info/loaded', info: INFO, preferredMode: null, preferredHarness: null },
        { type: 'stream/hello', bootId: 'b', protocol: 1, version: 'newer' },
      ],
      sessionState(),
    );
    banner.update(outdated);
    assert.equal(banner.el.hidden, false);
    assert.match(banner.el.textContent, /out of date/);
    const [retry, reload] = all(banner.el, 'button');
    assert.equal(retry.hidden, true);
    assert.equal(reload.hidden, false);
    reload.click();
    assert.equal(reloads, 1);
  });

  it('prefers the version problem to a refused stream', () => {
    const banner = createConnectionBanner({ onRetry: () => {}, onReload: () => {} });
    banner.update({ ...sessionState(), connection: 'refused', outdated: true });
    assert.match(banner.el.textContent, /out of date/);
  });
});
