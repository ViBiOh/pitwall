/** @returns {() => () => boolean} begins a call and returns a check that is true until a newer call begins */
export function createLatestGate() {
  let latest = 0;
  return () => {
    const mine = ++latest;
    return () => mine === latest;
  };
}
