/**
 * The one way an action reports a failed call: through `fail`, answering the fallback.
 * @template T
 * @template F
 * @param {() => Promise<T>} call
 * @param {(err: unknown) => void} fail
 * @param {F} fallback
 * @returns {Promise<T|F>}
 */
export async function attempt(call, fail, fallback) {
  try {
    return await call();
  } catch (err) {
    fail(err);
    return fallback;
  }
}
