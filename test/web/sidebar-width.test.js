import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { clampSidebarWidth, parseSidebarWidth } from '../../src/web/js/lib/sidebar-width.js';

describe('clampSidebarWidth', () => {
  /** @type {Record<string, {width: number, expected: number}>} */
  const cases = {
    'keeps a width within the limits': { width: 320, expected: 320 },
    'rounds to whole pixels': { width: 300.6, expected: 301 },
    'raises a width below the minimum': { width: 50, expected: 200 },
    'lowers a width above the maximum': { width: 900, expected: 480 },
  };
  for (const [name, { width, expected }] of Object.entries(cases)) {
    it(name, () => {
      assert.equal(clampSidebarWidth(width), expected);
    });
  }
});

describe('parseSidebarWidth', () => {
  /** @type {Record<string, {raw: string|null, expected: number}>} */
  const cases = {
    'falls back to the default when nothing was saved': { raw: null, expected: 272 },
    'falls back to the default for an empty value': { raw: '', expected: 272 },
    'falls back to the default for a value that is not a number': { raw: 'wide', expected: 272 },
    'reads a saved width': { raw: '320', expected: 320 },
    'keeps a saved width within the limits': { raw: '9999', expected: 480 },
  };
  for (const [name, { raw, expected }] of Object.entries(cases)) {
    it(name, () => {
      assert.equal(parseSidebarWidth(raw), expected);
    });
  }
});
