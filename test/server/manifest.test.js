import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { manifestFile } from '../../src/server/manifest.js';

const FILES_JSON = new URL('../../src/web/files.json', import.meta.url);

test('the manifest names the app after the server and picks the icon of its location', async () => {
  /** @type {string[]} */
  const listed = JSON.parse(await readFile(FILES_JSON, 'utf8'));
  const cases = {
    remote: { remote: true, icon: '/icon-remote.svg' },
    local: { remote: false, icon: '/icon-local.svg' },
    unknown: { remote: null, icon: '/icon.svg' },
  };
  for (const [name, { remote, icon }] of Object.entries(cases)) {
    const file = manifestFile({ name: 'dev "box"', remote });
    const manifest = JSON.parse(file.body.toString());
    assert.equal(file.type, 'application/manifest+json', name);
    assert.equal(manifest.id, '/', name);
    assert.equal(manifest.name, 'pitwall · dev "box"', name);
    assert.equal(manifest.short_name, manifest.name, name);
    assert.deepEqual(
      manifest.icons.map((/** @type {{src: string}} */ entry) => entry.src),
      [icon],
      name,
    );
    assert.ok(listed.includes(icon.slice(1)), `${name}: ${icon} is not served`);
  }
});
