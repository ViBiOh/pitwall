import { init } from './sdk-fixtures.js';
import { setupManager } from './manager.js';
import { settle } from './wait.js';

/**
 * Creates one session on a fake agent.
 * @param {Parameters<ReturnType<typeof setupManager>['manager']['create']>[0]} [request]
 * @param {Parameters<typeof setupManager>[0] & {init?: Parameters<typeof init>[0] | true}} [options] init makes Claude Code report system/init, with the given fields
 */
export async function startSession(request = {}, { init: initFields, ...setup } = {}) {
  const ctx = setupManager(setup);
  const session = await ctx.manager.create(request);
  const query = ctx.queries[0];
  if (initFields !== undefined) {
    query.emit(init(initFields === true ? {} : initFields));
    await settle();
  }
  return { ...ctx, session, query };
}
