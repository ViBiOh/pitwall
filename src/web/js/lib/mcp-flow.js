/**
 * @typedef {{phase: 'idle'}
 *   | {phase: 'starting'}
 *   | {phase: 'waiting', authUrl: string, paste: boolean, openedOnHost: boolean, expiresAt: number, error: string|null, submitting: boolean}
 *   | {phase: 'done'}
 *   | {phase: 'failed', message: string}} Flow
 */
/**
 * @typedef {{type: 'start'}
 *   | {type: 'started', result: import('./mcp.js').McpAuthStart}
 *   | {type: 'startFailed', message: string}
 *   | {type: 'submit'}
 *   | {type: 'submitted'}
 *   | {type: 'submitFailed', code: string, message: string}
 *   | {type: 'expire', now: number}
 *   | {type: 'cleared'}
 *   | {type: 'cancel'}} FlowEvent
 */

/** @type {Flow} */
export const IDLE = { phase: 'idle' };

export const EXPIRED = 'The sign in took too long. Start again.';
const FLOW_OVER = new Set(['no_auth_flow', 'auth_failed']);

/**
 * Where one server's sign in stands. The pasted address is never kept here: it lives in the input until the answer.
 * @param {Flow} flow
 * @param {FlowEvent} event
 * @returns {Flow}
 */
export function nextFlow(flow, event) {
  switch (event.type) {
    case 'start':
      return flow.phase === 'starting' ? flow : { phase: 'starting' };
    case 'started':
      return event.result.status === 'authorized'
        ? { phase: 'done' }
        : {
            phase: 'waiting',
            authUrl: event.result.authUrl,
            paste: event.result.paste,
            openedOnHost: event.result.openedOnHost === true,
            expiresAt: event.result.expiresAt,
            error: null,
            submitting: false,
          };
    case 'startFailed':
      return { phase: 'failed', message: event.message };
    case 'submit':
      return flow.phase === 'waiting' && !flow.submitting
        ? { ...flow, error: null, submitting: true }
        : flow;
    case 'submitted':
      return { phase: 'done' };
    case 'submitFailed':
      if (flow.phase !== 'waiting') {
        return flow;
      }
      return FLOW_OVER.has(event.code)
        ? { phase: 'failed', message: event.message }
        : { ...flow, error: event.message, submitting: false };
    case 'expire':
      return flow.phase === 'waiting' && event.now >= flow.expiresAt
        ? { phase: 'failed', message: EXPIRED }
        : flow;
    case 'cleared':
      return flow.phase === 'idle' ? flow : IDLE;
    case 'cancel':
      return IDLE;
  }
}

/**
 * @param {Flow} flow
 * @returns {string} what changes the screen, for deciding whether to draw again
 */
export function flowKey(flow) {
  switch (flow.phase) {
    case 'waiting':
      return `waiting|${flow.authUrl}|${flow.paste}|${flow.openedOnHost}|${flow.error}|${flow.submitting}`;
    case 'failed':
      return `failed|${flow.message}`;
    default:
      return flow.phase;
  }
}
