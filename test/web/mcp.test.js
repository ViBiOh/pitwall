import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  mcpSummary,
  SHOWN_SERVER_FIELDS,
  statusLabel,
  statusTone,
} from '../../src/web/js/lib/mcp.js';
import { sameRows } from '../../src/web/js/lib/rows.js';

/** @typedef {import('../../src/protocol.js').McpServerView} McpServerView */

/**
 * @param {string} name
 * @param {McpServerView['status']} status
 * @param {Partial<McpServerView>} [extra]
 * @returns {McpServerView}
 */
const server = (name, status, extra = {}) => ({ name, status, toolCount: 0, ...extra });

describe('mcp status', () => {
  const tones = new Map([
    ['connected', 'ok'],
    ['failed', 'danger'],
    ['needs-auth', 'warn'],
    ['pending', 'warn'],
    ['disabled', 'none'],
  ]);
  for (const [status, tone] of tones) {
    it(`${status} is ${tone}`, () => {
      assert.equal(statusTone(/** @type {any} */ (status)), tone);
      assert.notEqual(statusLabel(/** @type {any} */ (status)), '');
    });
  }

  it('shows a status it does not know as it is', () => {
    assert.equal(statusLabel(/** @type {any} */ ('exploded')), 'exploded');
  });
});

describe('mcpSummary', () => {
  const cases = new Map([
    ['no servers', { servers: [], tone: 'none', label: 'No MCP servers' }],
    [
      'only disabled servers',
      { servers: [server('a', 'disabled')], tone: 'none', label: 'MCP servers disabled' },
    ],
    [
      'all connected',
      {
        servers: [server('a', 'connected'), server('b', 'connected')],
        tone: 'ok',
        label: '2 MCP servers connected',
      },
    ],
    [
      'one waiting',
      {
        servers: [server('a', 'connected'), server('b', 'pending')],
        tone: 'warn',
        label: '1 of 2 MCP servers need attention',
      },
    ],
    [
      'one needing sign in',
      {
        servers: [server('a', 'needs-auth')],
        tone: 'warn',
        label: '1 of 1 MCP servers need attention',
      },
    ],
    [
      'failure beats waiting',
      {
        servers: [server('a', 'failed'), server('b', 'pending'), server('c', 'connected')],
        tone: 'danger',
        label: '1 of 3 MCP servers failed',
      },
    ],
    [
      'disabled servers do not count',
      {
        servers: [server('a', 'connected'), server('b', 'disabled')],
        tone: 'ok',
        label: '1 MCP servers connected',
      },
    ],
  ]);
  for (const [name, { servers, tone, label }] of cases) {
    it(name, () => assert.deepEqual(mcpSummary(servers), { tone, label }));
  }
});

describe('sameRows of servers', () => {
  const base = server('db', 'connected', { source: 'user', toolCount: 3, transport: 'stdio' });
  const cases = new Map([
    ['equal lists', [[base], [{ ...base }], true]],
    ['two empty lists', [[], [], true]],
    ['a different length', [[base], [], false]],
    ['a different name', [[base], [{ ...base, name: 'other' }], false]],
    ['a different status', [[base], [{ ...base, status: 'failed' }], false]],
    ['a different source', [[base], [{ ...base, source: 'project' }], false]],
    ['a different tool count', [[base], [{ ...base, toolCount: 4 }], false]],
    ['a different error', [[base], [{ ...base, error: 'x' }], false]],
    ['a different transport', [[base], [{ ...base, transport: 'http' }], false]],
  ]);
  for (const [name, [left, right, want]] of cases) {
    it(name, () =>
      assert.equal(
        sameRows(
          /** @type {McpServerView[]} */ (left),
          /** @type {McpServerView[]} */ (right),
          SHOWN_SERVER_FIELDS,
        ),
        want,
      ),
    );
  }
});
