/**
 * @typedef {object} ShellResult
 * @property {string} stdout
 * @property {string} stderr
 * @property {number | null} exitCode   null when a signal ended the shell or it never started
 * @property {string | null} signal
 * @property {boolean} timedOut
 * @property {boolean} cancelled
 * @property {boolean} truncated        either stream lost its middle
 * @property {number} durationMs
 */

/**
 * @param {Partial<ShellResult>} [overrides]
 * @returns {ShellResult} the result of a command that did not run, unless overrides say otherwise
 */
export function blankShellResult(overrides = {}) {
  return {
    stdout: '',
    stderr: '',
    exitCode: null,
    signal: null,
    timedOut: false,
    cancelled: false,
    truncated: false,
    durationMs: 0,
    ...overrides,
  };
}

/** @param {ShellResult} result */
export function shellOutcome({ exitCode, signal, timedOut, cancelled }) {
  if (cancelled) {
    return 'cancelled';
  }
  if (timedOut) {
    return 'timed out';
  }
  return exitCode === null ? `signal ${signal ?? 'unknown'}` : `exit ${exitCode}`;
}
