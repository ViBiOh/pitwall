import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { installDom } from './dom.js';

installDom();
const {
  closeStaleNotifications,
  initialNotifyState,
  showNotification,
  toggleNotify,
  updateChrome,
} = await import('../../../src/web/js/ui/notify.js');

/** @type {Map<string, string>} */
let stored;
const prefs = {
  read: (/** @type {string} */ key) => stored.get(key) ?? null,
  write: (/** @type {string} */ key, /** @type {string} */ value) => void stored.set(key, value),
};

/** @type {{permission: string, answer: string, requests: number, shown: {title: string, options: any, listeners: Map<string, () => void>, closed: boolean}[]}} */
let fake;

function installNotification() {
  fake = { permission: 'default', answer: 'granted', requests: 0, shown: [] };
  class FakeNotification {
    static get permission() {
      return fake.permission;
    }
    static async requestPermission() {
      fake.requests += 1;
      fake.permission = fake.answer;
      return fake.answer;
    }
    /**
     * @param {string} title
     * @param {any} options
     */
    constructor(title, options) {
      this.entry = { title, options, listeners: new Map(), closed: false };
      fake.shown.push(this.entry);
    }
    /**
     * @param {string} type
     * @param {() => void} listener
     */
    addEventListener(type, listener) {
      this.entry.listeners.set(type, listener);
    }
    close() {
      this.entry.closed = true;
    }
  }
  Object.assign(globalThis, { Notification: FakeNotification });
  Object.assign(/** @type {any} */ (globalThis).window, { Notification: FakeNotification });
}

beforeEach(() => {
  installDom();
  stored = new Map();
  installNotification();
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'Notification');
});

describe('initialNotifyState', () => {
  const cases = new Map([
    [
      'unsupported without the API',
      { api: false, permission: 'default', pref: null, want: 'unsupported' },
    ],
    [
      'denied when the browser denies',
      { api: true, permission: 'denied', pref: 'on', want: 'denied' },
    ],
    ['on when granted and chosen', { api: true, permission: 'granted', pref: 'on', want: 'on' }],
    [
      'off when granted but switched off',
      { api: true, permission: 'granted', pref: 'off', want: 'off' },
    ],
    [
      'off when granted but never chosen',
      { api: true, permission: 'granted', pref: null, want: 'off' },
    ],
    ['off when not asked yet', { api: true, permission: 'default', pref: 'on', want: 'off' }],
  ]);
  for (const [name, { api, permission, pref, want }] of cases) {
    it(name, () => {
      if (!api) {
        Reflect.deleteProperty(/** @type {any} */ (globalThis).window, 'Notification');
      }
      fake.permission = permission;
      if (pref !== null) {
        stored.set('pitwall.notify', pref);
      }
      assert.equal(initialNotifyState(prefs), want);
    });
  }
});

describe('toggleNotify', () => {
  it('turns off from on and remembers it', async () => {
    assert.equal(await toggleNotify('on', prefs), 'off');
    assert.equal(stored.get('pitwall.notify'), 'off');
    assert.equal(fake.requests, 0);
  });

  it('asks for permission from off and remembers a yes', async () => {
    assert.equal(await toggleNotify('off', prefs), 'on');
    assert.equal(stored.get('pitwall.notify'), 'on');
  });

  it('reports a refusal as denied', async () => {
    fake.answer = 'denied';
    assert.equal(await toggleNotify('off', prefs), 'denied');
    assert.equal(stored.has('pitwall.notify'), false);
  });

  it('stays off when the prompt is dismissed', async () => {
    fake.answer = 'default';
    assert.equal(await toggleNotify('off', prefs), 'off');
  });

  for (const state of /** @type {const} */ (['denied', 'unsupported'])) {
    it(`leaves ${state} alone`, async () => {
      assert.equal(await toggleNotify(state, prefs), state);
      assert.equal(fake.requests, 0);
    });
  }

  it('keeps the current state when the browser throws', async () => {
    Object.assign(globalThis.Notification, {
      requestPermission: async () => {
        throw new Error('blocked');
      },
    });
    assert.equal(await toggleNotify('off', prefs), 'off');
  });
});

describe('showNotification', () => {
  it('shows the title and body, tagged by session so repeats replace each other', () => {
    showNotification({ title: 'Claude finished', body: 'Fix', sessionId: 's1' }, () => {});
    assert.equal(fake.shown[0].title, 'Claude finished');
    assert.equal(fake.shown[0].options.body, 'Fix');
    assert.equal(fake.shown[0].options.tag, 's1');
  });

  it('focuses the window, opens the session and closes on click', () => {
    /** @type {string[]} */
    const log = [];
    Object.assign(/** @type {any} */ (globalThis).window, { focus: () => log.push('focus') });
    showNotification({ title: 't', body: 'b', sessionId: 's1' }, () => log.push('open'));
    fake.shown[0].listeners.get('click')?.();
    assert.deepEqual(log, ['focus', 'open']);
    assert.equal(fake.shown[0].closed, true);
  });
});

describe('closeStaleNotifications', () => {
  it('closes the notifications whose cause is gone and keeps the others', () => {
    showNotification({ title: 'a', body: '', sessionId: 'a', kind: 'permission' }, () => {});
    showNotification({ title: 'b', body: '', sessionId: 'b', kind: 'done' }, () => {});
    closeStaleNotifications((sessionId, kind) => sessionId === 'b' && kind === 'done');
    assert.deepEqual(
      fake.shown.map((entry) => entry.closed),
      [true, false],
    );
    closeStaleNotifications(() => false);
    assert.deepEqual(
      fake.shown.map((entry) => entry.closed),
      [true, true],
    );
  });

  it('forgets a notification the user clicked', () => {
    Object.assign(/** @type {any} */ (globalThis).window, { focus: () => {} });
    showNotification({ title: 'a', body: '', sessionId: 'a' }, () => {});
    fake.shown[0].listeners.get('click')?.();
    fake.shown[0].closed = false;
    closeStaleNotifications(() => false);
    assert.equal(fake.shown[0].closed, false);
  });
});

describe('updateChrome', () => {
  it('writes the title and icon only when they change', () => {
    /** @type {string[]} */
    const writes = [];
    const link = {
      setAttribute: (/** @type {string} */ _name, /** @type {string} */ value) =>
        writes.push(value),
    };
    Object.assign(globalThis.document, { querySelector: () => link, title: '' });
    updateChrome({ title: 'A', icon: 'busy' });
    updateChrome({ title: 'A', icon: 'busy' });
    updateChrome({ title: 'B', icon: 'alert' });
    assert.deepEqual(writes, ['/icon-busy.svg', '/icon-alert.svg']);
    assert.equal(globalThis.document.title, 'B');
  });
});
