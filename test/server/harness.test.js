import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeHarness } from '../../src/server/harness.js';

test('fork follows the history source', () => {
  const base = {
    id: 'x',
    label: 'X',
    modes: false,
    compact: false,
    mcpToggle: false,
    resumeCommand: 'x --resume',
  };
  const cases = {
    'a source that forks': [async () => 'copy', true],
    'a source that cannot': [null, false],
  };
  for (const [name, [fork, expected]] of Object.entries(cases)) {
    const history = /** @type {import('../../src/server/harness.js').HistorySource} */ (
      /** @type {unknown} */ ({ fork })
    );
    assert.equal(describeHarness(base, history).fork, expected, name);
  }
});
