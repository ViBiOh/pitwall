const STORAGE_KEY = 'pitwall.notify';

/** @typedef {'off'|'on'|'denied'|'unsupported'} NotifyState */
/** @typedef {{read: (key: string) => string|null, write: (key: string, value: string) => void}} Preferences */

/**
 * @param {Preferences} prefs
 * @returns {NotifyState}
 */
export function initialNotifyState(prefs) {
  if (!('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'denied') {
    return 'denied';
  }
  return Notification.permission === 'granted' && prefs.read(STORAGE_KEY) === 'on' ? 'on' : 'off';
}

/**
 * Must run inside a user gesture: browsers refuse the permission prompt otherwise.
 * @param {NotifyState} current
 * @param {Preferences} prefs
 * @returns {Promise<NotifyState>}
 */
export async function toggleNotify(current, prefs) {
  try {
    if (current === 'on') {
      prefs.write(STORAGE_KEY, 'off');
      return 'off';
    }
    if (current !== 'off') {
      return current;
    }
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return permission === 'denied' ? 'denied' : 'off';
    }
    prefs.write(STORAGE_KEY, 'on');
    return 'on';
  } catch {
    return current;
  }
}

/**
 * @param {{title: string, body: string, sessionId: string}} item
 * @param {() => void} onClick
 */
export function showNotification(item, onClick) {
  const notification = new Notification(item.title, {
    body: item.body,
    tag: item.sessionId,
    icon: '/icon.svg',
  });
  notification.addEventListener('click', () => {
    window.focus();
    onClick();
    notification.close();
  });
}

const ICON_FILES = { idle: '/icon.svg', busy: '/icon-busy.svg', alert: '/icon-alert.svg' };

let lastTitle = '';
let lastIcon = '';

/** @param {{title: string, icon: import('../lib/chrome.js').ChromeIcon}} chrome */
export function updateChrome({ title, icon }) {
  if (title !== lastTitle) {
    lastTitle = title;
    document.title = title;
  }
  const href = ICON_FILES[icon];
  if (href !== lastIcon) {
    lastIcon = href;
    document.querySelector('link[rel="icon"]')?.setAttribute('href', href);
  }
}
