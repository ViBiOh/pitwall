/**
 * The process groups of finished commands that still have members: a job a command left running
 * in the background outlives the command but not the session.
 * @param {object} deps
 * @param {(pid: number, signal: NodeJS.Signals | 0) => void} deps.killProcess
 * @param {number} deps.probeMs how often the groups are checked for members
 * @param {number} deps.killGraceMs
 */
export function createGroupKeeper({ killProcess, probeMs, killGraceMs }) {
  /** @type {Set<number>} */
  const groups = new Set();
  /** @type {ReturnType<typeof setInterval> | null} */
  let probe = null;

  /**
   * @param {number} group
   * @param {NodeJS.Signals | 0} signal
   * @returns {boolean} false when the group is gone
   */
  function signalGroup(group, signal) {
    try {
      killProcess(-group, signal);
      return true;
    } catch {
      return false;
    }
  }

  function forgetEmpty() {
    for (const group of groups) {
      if (!signalGroup(group, 0)) {
        groups.delete(group);
      }
    }
    if (groups.size === 0 && probe !== null) {
      clearInterval(probe);
      probe = null;
    }
  }

  return {
    /** @param {number} group */
    keep(group) {
      if (!signalGroup(group, 0)) {
        return;
      }
      groups.add(group);
      if (probe === null) {
        probe = setInterval(forgetEmpty, probeMs);
        probe.unref();
      }
    },
    stopAll() {
      forgetEmpty();
      const stopping = [...groups];
      groups.clear();
      for (const group of stopping) {
        signalGroup(group, 'SIGTERM');
      }
      if (stopping.length > 0) {
        setTimeout(() => {
          for (const group of stopping) {
            signalGroup(group, 'SIGKILL');
          }
        }, killGraceMs).unref();
      }
    },
  };
}
