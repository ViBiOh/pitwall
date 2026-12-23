import { createTicket } from './ticket.js';

/**
 * The value a select shows between a pick and the server's report of it. Only the latest pick
 * settles, so replies that arrive out of order cannot overwrite a newer pick.
 */
export function createPendingPick() {
  let confirmed = '';
  /** @type {string|null} */
  let picked = null;
  const newest = createTicket();

  return {
    /**
     * @param {string} choice
     * @returns {number} the ticket to settle the pick with
     */
    begin(choice) {
      picked = choice;
      return newest.begin();
    },
    /**
     * @param {number} ticket
     * @param {string|null} outcome the value in effect, null when the change failed
     * @returns {string|null} the value to put back on screen, null to leave the select as it is
     */
    settle(ticket, outcome) {
      if (newest.isStale(ticket)) {
        return null;
      }
      if (outcome === null) {
        picked = null;
        return confirmed;
      }
      picked = outcome;
      return null;
    },
    /**
     * The pick stays on screen until the server's own report catches up with it or moves elsewhere.
     * @param {string} reported
     * @returns {string} the value to show
     */
    show(reported) {
      if (picked !== null && (reported === picked || reported !== confirmed)) {
        picked = null;
      }
      confirmed = reported;
      return picked ?? reported;
    },
  };
}
