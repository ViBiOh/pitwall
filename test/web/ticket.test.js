import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createTicket } from '../../src/web/js/lib/ticket.js';

describe('createTicket', () => {
  it('makes an earlier ticket stale once another begins or the ticket is cancelled', () => {
    const ticket = createTicket();
    const first = ticket.begin();
    assert.equal(ticket.isStale(first), false);
    const second = ticket.begin();
    assert.equal(ticket.isStale(first), true);
    ticket.cancel();
    assert.equal(ticket.isStale(second), true);
  });
});
