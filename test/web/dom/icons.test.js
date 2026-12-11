import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { installDom } from './dom.js';

installDom();
const { icon } = await import('../../../src/web/js/ui/icons.js');

describe('icon', () => {
  const cases = {
    'a known name': ['check', 1],
    'an unknown name draws nothing instead of throwing': ['nope', 0],
  };
  for (const [name, [iconName, paths]] of Object.entries(cases)) {
    it(name, () => {
      const svg = /** @type {any} */ (icon(String(iconName)));
      assert.equal(svg.childNodes.length, paths);
      assert.equal(svg.getAttribute('class'), `icon icon-${iconName}`);
    });
  }
});
