import { revealInvisible } from './format.js';

/** @typedef {'local'|'remote'} HostLocation */

// darwin holds "win", so Apple systems are matched before Windows
const OS_FAMILIES = /** @type {const} */ ([
  ['ios', /iphone|ipad|ios/i],
  ['android', /android/i],
  ['mac', /mac|darwin/i],
  ['windows', /win/i],
  ['linux', /linux|x11/i],
]);

/**
 * @param {string} platform the platform name of Node, a user agent or its platform hint
 * @returns {string|null}
 */
function osFamily(platform) {
  return OS_FAMILIES.find(([, pattern]) => pattern.test(platform))?.[0] ?? null;
}

/**
 * @param {{remote: boolean|null, platform: string}|null} info
 * @param {string} browserPlatform
 * @returns {HostLocation|null} null until the server is known
 */
export function hostLocation(info, browserPlatform) {
  if (info === null) {
    return null;
  }
  if (info.remote !== null) {
    return info.remote ? 'remote' : 'local';
  }
  const server = osFamily(info.platform);
  const browser = osFamily(browserPlatform);
  return server !== null && browser !== null && server !== browser ? 'remote' : 'local';
}

/**
 * @param {{name: string, host: string}|null} info
 * @param {string} name the label on screen, which survives a lost connection
 * @param {HostLocation|null} location
 * @returns {string} tooltip text: the host only when it says something the name does not
 */
export function hostTitle(info, name, location) {
  const label =
    info === null || info.name === info.host
      ? revealInvisible(name)
      : `${revealInvisible(info.name)} on ${revealInvisible(info.host)}`;
  return location === null ? label : `${label}, ${location}`;
}
