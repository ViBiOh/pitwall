/** @typedef {import('../../../protocol.js').McpServerView} McpServerView */
/** @typedef {import('../../../protocol.js').McpStatus} McpStatus */
/** @typedef {'none'|'ok'|'warn'|'bad'} McpTone */
/** @typedef {import('../../../protocol.js').McpAuthResult} McpAuthStart */

/** @type {Record<McpStatus, string>} */
const STATUS_LABELS = {
  connected: 'Connected',
  failed: 'Failed',
  'needs-auth': 'Needs sign in',
  pending: 'Connecting',
  disabled: 'Disabled',
};

/**
 * @param {McpStatus} status
 * @returns {string}
 */
export function statusLabel(status) {
  return STATUS_LABELS[status] ?? status;
}

/**
 * @param {McpStatus} status
 * @returns {McpTone} the colour of one server's dot
 */
export function statusTone(status) {
  if (status === 'connected') {
    return 'ok';
  }
  if (status === 'failed') {
    return 'bad';
  }
  return status === 'disabled' ? 'none' : 'warn';
}

/**
 * Failure beats anything that is merely waiting, which beats all good.
 * @param {McpServerView[]} servers
 * @returns {{tone: McpTone, label: string}}
 */
export function mcpSummary(servers) {
  const active = servers.filter((server) => server.status !== 'disabled');
  if (active.length === 0) {
    return {
      tone: 'none',
      label: servers.length === 0 ? 'No MCP servers' : 'MCP servers disabled',
    };
  }
  const failed = active.filter((server) => server.status === 'failed').length;
  if (failed > 0) {
    return { tone: 'bad', label: `${failed} of ${active.length} MCP servers failed` };
  }
  const waiting = active.filter((server) => server.status !== 'connected').length;
  if (waiting > 0) {
    return { tone: 'warn', label: `${waiting} of ${active.length} MCP servers need attention` };
  }
  return { tone: 'ok', label: `${active.length} MCP servers connected` };
}

/**
 * @param {McpServerView[]} a
 * @param {McpServerView[]} b
 * @returns {boolean}
 */
export function sameServers(a, b) {
  return (
    a.length === b.length &&
    a.every((server, index) => {
      const other = b[index];
      return (
        server.name === other.name &&
        server.status === other.status &&
        server.source === other.source &&
        server.toolCount === other.toolCount &&
        server.error === other.error &&
        server.transport === other.transport
      );
    })
  );
}
