import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CONNECTION_TONES,
  DOT_TONES,
  STATUS_TONES,
  TOOL_STATUS_TONES,
  withTone,
} from '../../src/web/js/lib/tones.js';

describe('withTone', () => {
  /** @type {Record<string, [import('../../src/web/js/lib/tones.js').Tone|null, string]>} */
  const cases = {
    'a tone adds its class': ['warn', 'pill tone-warn'],
    'no tone leaves the classes alone': [null, 'pill'],
  };
  for (const [name, [tone, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(withTone('pill', tone), want));
  }
});

describe('the tone of a state', () => {
  it('colours the states that need a look and leaves the calm ones plain', () => {
    assert.deepEqual(
      [
        STATUS_TONES.running,
        STATUS_TONES.awaiting,
        STATUS_TONES.failed,
        STATUS_TONES.idle,
        STATUS_TONES.readonly,
      ],
      ['running', 'warn', 'danger', null, null],
    );
    assert.deepEqual(
      [DOT_TONES.unread, DOT_TONES.background, DOT_TONES.awaiting, DOT_TONES.failed],
      ['ok', 'running', 'warn', 'danger'],
    );
    assert.deepEqual(
      [CONNECTION_TONES.open, CONNECTION_TONES.reconnecting, CONNECTION_TONES.refused],
      ['ok', 'warn', 'danger'],
    );
    assert.deepEqual(
      [TOOL_STATUS_TONES.done, TOOL_STATUS_TONES.error, TOOL_STATUS_TONES.denied],
      ['ok', 'danger', null],
    );
  });
});
