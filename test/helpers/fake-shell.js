/** @typedef {import('../../src/server/shell.js').ShellResult} ShellResult */

/**
 * @param {Partial<ShellResult>} [fields]
 * @returns {ShellResult}
 */
const shellResult = (fields = {}) => ({
  stdout: '',
  stderr: '',
  exitCode: 0,
  signal: null,
  timedOut: false,
  cancelled: false,
  truncated: false,
  durationMs: 5,
  ...fields,
});

/**
 * A runner that never spawns anything: each run waits until the test finishes it.
 * @typedef {object} FakeRun
 * @property {string} command
 * @property {number} kills
 * @property {(fields?: Partial<ShellResult>) => void} finish
 */

export function createFakeShell() {
  /** @type {FakeRun[]} */
  const runs = [];
  /** @type {Parameters<import('../../src/server/shell.js').CreateShellRunner>[0][]} */
  const created = [];
  // Runners closed, which is how a session stops what its commands left in the background
  const closed = { count: 0 };

  /** @type {import('../../src/server/shell.js').CreateShellRunner} */
  const createShell = (options) => {
    created.push(options);
    return {
      run(command) {
        /** @type {(result: ShellResult) => void} */
        let resolve = () => {};
        /** @type {Promise<ShellResult>} */
        const promise = new Promise((done) => {
          resolve = done;
        });
        /** @type {FakeRun} */
        const run = {
          command,
          kills: 0,
          finish: (fields) =>
            resolve(shellResult({ ...(run.kills > 0 && { cancelled: true }), ...fields })),
        };
        runs.push(run);
        return {
          promise,
          kill: () => {
            run.kills += 1;
          },
        };
      },
      close() {
        closed.count += 1;
      },
    };
  };
  return { createShell, runs, created, closed };
}
