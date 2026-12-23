/**
 * Tells a late answer from the one still wanted: every `begin` makes the earlier ones stale, as
 * does `cancel`.
 */
export function createTicket() {
  let current = 0;
  return {
    /** @returns {number} */
    begin() {
      current += 1;
      return current;
    },
    cancel() {
      current += 1;
    },
    /**
     * @param {number} ticket
     * @returns {boolean}
     */
    isStale(ticket) {
      return ticket !== current;
    },
  };
}
