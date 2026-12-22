import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { attempt } from '../../src/web/js/lib/attempt.js';

describe('attempt', () => {
  /** @type {Record<string, [() => Promise<unknown>, unknown, unknown[]]>} */
  const cases = {
    'answers what the call answers': [async () => 'done', 'done', []],
    'answers the fallback and reports a failure': [
      async () => {
        throw new Error('refused');
      },
      'fallback',
      ['refused'],
    ],
  };
  for (const [name, [call, want, reported]] of Object.entries(cases)) {
    it(name, async () => {
      /** @type {unknown[]} */
      const failures = [];
      const result = await attempt(
        call,
        (err) => failures.push(err instanceof Error ? err.message : err),
        'fallback',
      );
      assert.equal(result, want);
      assert.deepEqual(failures, reported);
    });
  }
});
