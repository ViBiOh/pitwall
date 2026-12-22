/** @type {import('../lib/timer.js').RandomTimers<ReturnType<typeof setTimeout>>} */
export const REAL_TIMERS = {
  setTimeout: (callback, millis) => setTimeout(callback, millis),
  clearTimeout: (handle) => clearTimeout(handle),
  random: () => Math.random(),
};
