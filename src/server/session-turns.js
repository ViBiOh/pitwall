/**
 * What the session knows of the turns of Claude Code: whether one runs, which sends it has not
 * started yet, and whether an interrupt was asked for. Claude Code reports a turn only through
 * results, state changes and main thread output, so each report is one transition here.
 */
export function createSessionTurns() {
  let active = false;
  // Sends that Claude Code has not started a turn for yet
  /** @type {Set<string>} */
  const awaiting = new Set();
  // Claude Code reported a running turn that no result or idle report has ended
  let claudeRunning = false;
  let interruptRequested = false;
  let interruptedTurn = false;

  return {
    get active() {
      return active;
    },

    /** @param {number} pendingRequests approvals Claude Code waits on */
    isBusy: (pendingRequests) => active || awaiting.size > 0 || pendingRequests > 0,

    /** @param {string} uuid a message handed to Claude Code */
    deliver(uuid) {
      active = true;
      awaiting.add(uuid);
    },

    requestInterrupt() {
      interruptRequested = true;
    },

    interruptRefused() {
      interruptRequested = false;
    },

    /**
     * Claude Code reports nothing for a message it cancelled before starting it. When those were
     * the only sends it had not started and no turn runs, it is idle and no report will say so.
     * @param {string[]} cancelled
     * @param {boolean} halted the session is closing or failed, so no report is awaited
     * @returns {boolean} whether the cancel left Claude Code idle
     */
    cancelAwaiting(cancelled, halted) {
      const before = awaiting.size;
      for (const uuid of cancelled) {
        awaiting.delete(uuid);
      }
      if (before === 0 || awaiting.size > 0 || claudeRunning || halted) {
        return false;
      }
      active = false;
      interruptRequested = false;
      return true;
    },

    /**
     * A result: Claude Code started on the next queued turn, or is idle.
     * @param {{queuedTurnCount?: number | null, ok: boolean}} output
     */
    endTurn({ queuedTurnCount, ok }) {
      const queued = (queuedTurnCount ?? 0) > 0;
      active = queued;
      claudeRunning = queued;
      awaiting.clear();
      interruptedTurn = interruptRequested && !ok;
      interruptRequested = false;
    },

    /** @returns {boolean} whether the turn that ends was interrupted; asked once per turn end */
    takeInterrupted() {
      const interrupted = interruptedTurn;
      interruptedTurn = false;
      return interrupted;
    },

    /** @returns {boolean} whether the session just became active */
    markWorking() {
      claudeRunning = true;
      if (active) {
        return false;
      }
      active = true;
      return true;
    },

    /**
     * @param {string} state what session_state_changed reported
     * @returns {boolean} whether Claude Code is idle
     */
    reportState(state) {
      const idle = state === 'idle';
      active = !idle;
      claudeRunning = !idle;
      if (idle) {
        interruptRequested = false;
      } else {
        // An idle report can still be on its way for the turn before a send, so only a
        // started turn proves that Claude Code took the message
        awaiting.clear();
      }
      return idle;
    },
  };
}
