const WAIT_DEADLINE_MS = 3000;

export const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Checks the condition once per turn of the event loop, so I/O and timers make progress between
 * checks and nothing sleeps. One timer bounds the wait; the test runner's own timeout bounds
 * the test.
 * @param {() => unknown | Promise<unknown>} condition
 * @param {string} [what]
 */
export async function waitFor(condition, what = 'condition') {
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
  }, WAIT_DEADLINE_MS);
  try {
    while (!(await condition())) {
      if (expired) {
        throw new Error(`timed out waiting for ${what}`);
      }
      await settle();
    }
  } finally {
    clearTimeout(timer);
  }
}
