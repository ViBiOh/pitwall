/** @type {{userAgentData?: {platform?: string}, userAgent?: string}} */
const agent = globalThis.navigator ?? {};

export const IS_APPLE = /mac|iphone|ipad/i.test(
  agent.userAgentData?.platform ?? agent.userAgent ?? '',
);
