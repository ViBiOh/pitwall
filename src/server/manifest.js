import { SVG_CONTENT_TYPE, toStaticFile } from './static.js';

export const MANIFEST_PATH = '/manifest.webmanifest';
const MANIFEST_CONTENT_TYPE = 'application/manifest+json';
const BACKGROUND_COLOR = '#0f1012';

/**
 * Only the browser can guess an unknown location (see hostLocation in js/lib/host.js), so the
 * manifest falls back to the plain icon.
 * @param {boolean | null} remote
 * @returns {string}
 */
function iconPath(remote) {
  if (remote === null) {
    return '/icon.svg';
  }
  return remote ? '/icon-remote.svg' : '/icon-local.svg';
}

/**
 * Apps installed from several servers get their name and icon from here, which is how they are
 * told apart in the dock and the window switcher.
 * @param {{name: string, remote: boolean | null}} config
 * @returns {import('./static.js').StaticFile}
 */
export function manifestFile({ name, remote }) {
  const title = `pitwall · ${name}`;
  const manifest = {
    // Browsers know an installed app by its id: another one would install a second app
    id: '/',
    name: title,
    short_name: title,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: BACKGROUND_COLOR,
    theme_color: BACKGROUND_COLOR,
    icons: [{ src: iconPath(remote), sizes: 'any', type: SVG_CONTENT_TYPE, purpose: 'any' }],
  };
  return toStaticFile(Buffer.from(JSON.stringify(manifest)), MANIFEST_CONTENT_TYPE);
}
