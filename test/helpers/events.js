import assert from 'node:assert/strict';

/**
 * @param {{log: {all: () => object[]}}} session
 * @returns {Record<string, any>[]}
 */
export const eventsOf = (session) => /** @type {Record<string, any>[]} */ (session.log.all());

/**
 * @param {{log: {all: () => object[]}}} session
 * @param {string} type
 * @returns {Record<string, any>}
 */
export function findEvent(session, type) {
  const found = eventsOf(session).find((event) => event.type === type);
  assert.ok(found, `no ${type} event`);
  return found;
}
