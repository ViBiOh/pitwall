import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/**
 * @param {unknown} navigatorValue
 * @param {string} tag
 * @returns {Promise<boolean>}
 */
async function isApple(navigatorValue, tag) {
  Object.defineProperty(globalThis, 'navigator', { value: navigatorValue, configurable: true });
  const module = await import(`../../../src/web/js/ui/platform.js?${tag}`);
  return module.IS_APPLE;
}

describe('IS_APPLE', () => {
  const cases = new Map([
    ['client hints on macOS', [{ userAgentData: { platform: 'macOS' } }, true]],
    ['client hints on Linux', [{ userAgentData: { platform: 'Linux' } }, false]],
    [
      'client hints win over the user agent',
      [{ userAgentData: { platform: 'Linux' }, userAgent: 'Macintosh' }, false],
    ],
    [
      'a Mac user agent without client hints',
      [{ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)' }, true],
    ],
    ['an iPhone user agent', [{ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' }, true]],
    ['a Linux user agent', [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, false]],
    ['a Windows user agent', [{ userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }, false]],
    ['nothing to go on', [{}, false]],
  ]);
  let count = 0;
  for (const [name, [value, want]] of cases) {
    it(name, async () => {
      count += 1;
      assert.equal(await isApple(value, `case${count}`), want);
    });
  }
});
