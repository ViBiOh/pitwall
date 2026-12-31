import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { pastSession, summary } from '../helpers/wire-events.js';
import { all, fakeEvent, focused, installDom, one, pause } from './dom.js';
import { INFO, TWO_HARNESSES, run } from './state.js';

installDom();
const { createApp } = await import('../../../src/web/js/ui/app.js');
const { createStore, reducer } = await import('../../../src/web/js/lib/store.js');
const { resolveKey } = await import('../../../src/web/js/lib/keymap.js');

/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */
/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */

/** @type {string[]} */
let calls;
/** @type {{getState: () => AppState, dispatch: (action: Action) => void, subscribe: (listener: () => void) => () => void}} */
let store;
/** @type {ReturnType<typeof createApp>} */
let app;
/** @type {any} */
let root;
/** @type {Record<string, unknown>} */
let answers;

const SDK_ID = '11111111-2222-4333-8444-555555555555';
const PAST = pastSession({ id: 'p1', title: 'Fix the flaky test', cwd: '/work/app' });

/** @param {Action[]} actions */
async function send(...actions) {
  for (const action of actions) {
    store.dispatch(action);
  }
  await pause();
}

function pressEscape() {
  const event = {
    key: 'Escape',
    code: 'Escape',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    target: document.body,
  };
  const resolved = resolveKey(event, app.keyContext(/** @type {any} */ (event)));
  if (resolved !== null) {
    app.handle(resolved.command);
  }
}

beforeEach(() => {
  installDom();
  calls = [];
  store = createStore(
    reducer,
    run([
      { type: 'info/loaded', info: INFO, preferredMode: null },
      {
        type: 'past/loaded',
        cwd: null,
        archived: false,
        items: [PAST],
        hasMore: false,
        nextOffset: 1,
        append: false,
      },
      { type: 'boot/ready' },
    ]),
  );
  answers = {
    previewCleanup: { count: 4 },
    runCleanup: null,
    deleteSession: null,
  };
  const actions = /** @type {import('../../../src/web/js/ui/app.js').Actions} */ (
    new Proxy(
      {},
      {
        get:
          (_target, name) =>
          async (/** @type {unknown[]} */ ...args) => {
            calls.push(`${String(name)} ${JSON.stringify(args)}`);
            return answers[String(name)];
          },
      },
    )
  );
  root = document.createElement('div');
  app = createApp({
    store,
    actions,
    root,
  });
  mock.timers.enable({ apis: ['setInterval'] });
  app.start();
});

afterEach(() => {
  mock.timers.reset();
});

describe('sending now from the keyboard', () => {
  /** @type {Record<string, {waiting: import('../../../src/protocol.js').WaitingMessage[], text: string, want: string[]}>} */
  const cases = {
    'an empty box sends what waits': {
      waiting: [{ uuid: 'm1', canSendNow: true }],
      text: '',
      want: ['sendNow ["s1","m1"]'],
    },
    'an empty box with nothing waiting does nothing': { waiting: [], text: '', want: [] },
    'a draft is sent, and the turn gives way to it': {
      waiting: [{ uuid: 'm1', canSendNow: true }],
      text: 'stop that',
      want: ['send ["stop that",[],{"shell":false,"now":true,"target":"s1"}]'],
    },
  };
  for (const [name, { waiting, text, want }] of Object.entries(cases)) {
    it(name, async () => {
      await send(
        { type: 'stream/sessions', sessions: [summary({ status: 'running', waiting })] },
        { type: 'route/changed', value: { view: 'session', id: 's1' } },
      );
      one(root, 'textarea').value = text;
      calls.length = 0;
      app.handle('sendNow');
      await pause();
      assert.deepEqual(
        calls.filter((entry) => entry.startsWith('send')),
        want,
      );
    });
  }
});

describe('dialogs in the app', () => {
  it('closes a dialog on Escape before anything else behind it', async () => {
    await send(
      { type: 'ui/open', name: 'picker', open: true },
      { type: 'ui/dialog', value: { kind: 'cleanup', cwd: null } },
    );
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, true);
    calls.length = 0;
    pressEscape();
    assert.deepEqual(calls, ['closeDialog []']);
  });

  it('counts a dialog as an open overlay so Escape never interrupts the session', async () => {
    await send({ type: 'ui/dialog', value: { kind: 'cleanup', cwd: null } });
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, true);
    await send({ type: 'ui/dialog', value: null });
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, false);
  });

  it('reports a modal overlay apart from the other overlays', async () => {
    const modal = () => app.keyContext(/** @type {any} */ ({ target: document.body })).modalOpen;
    assert.equal(modal(), false);
    await send({ type: 'ui/open', name: 'help', open: true });
    assert.equal(modal(), true);
    await send(
      { type: 'ui/open', name: 'help', open: false },
      { type: 'ui/open', name: 'drawer', open: true },
    );
    assert.equal(modal(), false);
  });

  it('closes the terminal popover on Escape instead of interrupting a running session', async () => {
    await send(
      {
        type: 'stream/sessions',
        sessions: [summary({ id: 's1', status: 'running', sdkSessionId: SDK_ID })],
      },
      { type: 'route/changed', value: { view: 'session', id: 's1' } },
      { type: 'ui/popover', value: 'terminal' },
    );
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, true);
    calls.length = 0;
    pressEscape();
    assert.deepEqual(calls, ['setPopover [null]']);
  });

  it('closes the compact popover on Escape instead of interrupting a running session', async () => {
    await send(
      {
        type: 'stream/sessions',
        sessions: [
          summary({
            id: 's1',
            status: 'running',
            context: { percentage: 80, totalTokens: 160, maxTokens: 200, autoCompact: false },
          }),
        ],
      },
      { type: 'route/changed', value: { view: 'session', id: 's1' } },
      { type: 'ui/popover', value: 'compact' },
    );
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, true);
    calls.length = 0;
    pressEscape();
    assert.deepEqual(calls, ['setPopover [null]']);
  });

  it('closes what is open before the quick switcher opens', async () => {
    /** @type {Record<string, {open: Action[], closes: string[]}>} */
    const cases = {
      'a dialog': {
        open: [{ type: 'ui/dialog', value: { kind: 'cleanup', cwd: null } }],
        closes: ['closeDialog []'],
      },
      'the picker': {
        open: [{ type: 'ui/open', name: 'picker', open: true }],
        closes: ['setPicker [false]'],
      },
      'the help': {
        open: [{ type: 'ui/open', name: 'help', open: true }],
        closes: ['setHelp [false]'],
      },
      'header popovers': {
        open: [
          { type: 'stream/sessions', sessions: [summary({ id: 's1', sdkSessionId: SDK_ID })] },
          { type: 'route/changed', value: { view: 'session', id: 's1' } },
          { type: 'ui/popover', value: 'terminal' },
        ],
        closes: ['setPopover [null]'],
      },
      nothing: { open: [], closes: [] },
    };

    /** @type {Action[]} */
    const closeAll = [
      { type: 'ui/dialog', value: null },
      { type: 'ui/open', name: 'picker', open: false },
      { type: 'ui/open', name: 'help', open: false },
      { type: 'ui/popover', value: null },
    ];

    for (const [name, { open, closes }] of Object.entries(cases)) {
      await send(...open);
      calls.length = 0;
      app.handle('quickSwitch');
      assert.deepEqual(calls, [...closes, 'setSwitcher [true]'], name);
      await send(...closeAll);
    }
  });

  it('opens the new session dialog to ask for a harness when the server offers several', async () => {
    /** @type {Record<string, [typeof INFO, string[]]>} */
    const cases = {
      'one harness': [INFO, ['setPicker [false]', 'newSession []']],
      'two harnesses': [TWO_HARNESSES, ['setPicker [true]']],
    };
    for (const [name, [info, want]] of Object.entries(cases)) {
      await send({ type: 'info/refreshed', info });
      calls.length = 0;
      app.handle('newSession');
      assert.deepEqual(calls, want, name);
    }
  });

  it('only closes the quick switcher when it is already open', async () => {
    await send({ type: 'ui/open', name: 'switcher', open: true });
    calls.length = 0;
    app.handle('quickSwitch');
    assert.deepEqual(calls, ['setSwitcher [false]']);
  });

  it('keeps the focus in the switcher search box when it replaces a dialog', async () => {
    await send({ type: 'ui/dialog', value: { kind: 'cleanup', cwd: null } });
    await send(
      { type: 'ui/dialog', value: null },
      { type: 'ui/open', name: 'switcher', open: true },
    );
    assert.equal(focused(), one(root, '.switcher-input'));
  });

  it('shows the delete confirmation for the session picked and deletes only on confirm', async () => {
    await send({
      type: 'ui/dialog',
      value: { kind: 'delete', id: 'p1', title: PAST.title, cwd: PAST.cwd },
    });
    const form = one(root, 'form.confirm');
    assert.equal(form.parentNode.hidden, false);
    assert.equal(one(form, '.confirm-title').textContent, 'Fix the flaky test');
    assert.deepEqual(calls, []);
    all(form, 'button')[1].click();
    await pause();
    assert.deepEqual(calls, ['deleteSession ["p1",false]']);
  });

  it('opens the clean up dialog from the sidebar entry and counts with a dry run', async () => {
    const entry = all(root, 'button').find((button) => button.textContent === 'Clean up…');
    entry.click();
    assert.deepEqual(calls, ['openCleanup [null]']);
    await send({ type: 'ui/dialog', value: { kind: 'cleanup', cwd: null } });
    assert.deepEqual(calls.slice(1), [
      'previewCleanup [{"action":"archive","olderThanDays":30,"dryRun":true}]',
    ]);
  });

  it('tells the dialog how many sessions one cleanup can act on', async () => {
    answers.previewCleanup = { count: 1000 };
    await send({ type: 'ui/dialog', value: { kind: 'cleanup', cwd: null } });
    assert.equal(one(root, '.cleanup-count').textContent, '1000+ sessions will be archived');
  });

  it('wires the row menu to the rename, archive and delete actions', async () => {
    await send();
    const trigger = one(root, '.row-menu-button');
    const pick = (/** @type {number} */ index) => {
      trigger.click();
      all(one(root, '.row-menu'), 'button')[index].click();
    };
    pick(0);
    pick(1);
    pick(2);
    assert.deepEqual(calls, [
      `startRename ["${PAST.id}"]`,
      `archiveSession [${JSON.stringify(PAST)},true]`,
      `askDelete [${JSON.stringify(PAST)}]`,
    ]);
  });

  it('wires the archived toggle and the undo button', async () => {
    const toggle = one(root, 'input[name="show-archived"]');
    toggle.checked = true;
    toggle.dispatchEvent(fakeEvent('change'));
    await send({ type: 'ui/toast', message: 'Session archived', undoId: 'p1' });
    one(root, '.toast-action').click();
    assert.deepEqual(calls, ['setShowArchived [true]', 'undoArchive ["p1"]']);
  });

  it('sizes the sidebar column from the store and wires the resize handle', async () => {
    await send({ type: 'sidebarWidth/changed', value: 320 });
    assert.equal(one(root, '.app').cssProperties.get('--sidebar-width'), '320px');
    one(root, '.sidebar-resizer').dispatchEvent(fakeEvent('keydown', { key: 'ArrowRight' }));
    assert.deepEqual(calls, ['resizeSidebar [336]', 'saveSidebarWidth []']);
  });
});

describe('sessions in the app', () => {
  const LIVE = summary({ id: 's1', cwd: '/work/app', title: 'Live one' });

  /** @type {Action[]} */
  const openLive = [
    { type: 'stream/sessions', sessions: [LIVE] },
    { type: 'route/changed', value: { view: 'session', id: 's1' } },
  ];

  it('opens the next and the previous session in the order the sidebar lists them', async () => {
    await send(...openLive);
    calls.length = 0;
    app.handle('nextSession');
    app.handle('previousSession');
    assert.deepEqual(calls, ['openSession ["p1"]', 'openSession ["p1"]']);
  });

  it('closes the session on screen, asking first only while its agent works', async () => {
    /** @type {Record<string, {status: import('../../../src/protocol.js').SessionStatus, confirmed: boolean, want: string[]}>} */
    const cases = {
      'an idle session closes at once': {
        status: 'idle',
        confirmed: false,
        want: ['closeSession ["s1"]'],
      },
      'a running session closes once confirmed': {
        status: 'running',
        confirmed: true,
        want: [
          'confirm ["Claude Code is working in this session. Close it?"]',
          'closeSession ["s1"]',
        ],
      },
      'a session awaiting a decision stays when refused': {
        status: 'awaiting',
        confirmed: false,
        want: ['confirm ["Claude Code is working in this session. Close it?"]'],
      },
    };
    for (const [name, { status, confirmed, want }] of Object.entries(cases)) {
      await send(
        { type: 'stream/sessions', sessions: [{ ...LIVE, status }] },
        { type: 'route/changed', value: { view: 'session', id: 's1' } },
      );
      answers.confirm = confirmed;
      calls.length = 0;
      app.handle('closeSession');
      await pause();
      assert.deepEqual(calls, want, name);
    }
  });

  it('asks to delete the live or past session on screen', async () => {
    /** @type {Record<string, {route: Action, want: string[]}>} */
    const cases = {
      'a live session': {
        route: { type: 'route/changed', value: { view: 'session', id: 's1' } },
        want: [
          `askDelete [${JSON.stringify({ id: 's1', title: LIVE.title, cwd: LIVE.cwd, live: true })}]`,
        ],
      },
      'a past session': {
        route: { type: 'route/changed', value: { view: 'session', id: 'p1' } },
        want: [
          `askDelete [${JSON.stringify({ id: 'p1', title: PAST.title, cwd: PAST.cwd, live: false })}]`,
        ],
      },
      'no session': { route: { type: 'route/changed', value: { view: 'home' } }, want: [] },
    };
    for (const [name, { route, want }] of Object.entries(cases)) {
      await send({ type: 'stream/sessions', sessions: [LIVE] }, route);
      calls.length = 0;
      app.handle('deleteSession');
      assert.deepEqual(calls, want, name);
    }
  });

  it('closes nothing without a live session on screen', async () => {
    app.handle('closeSession');
    await pause();
    assert.deepEqual(calls, []);
  });

  it('puts the focus in the message box when a card opens its session', async () => {
    const cards = () => all(root, '.session-card');
    await send({ type: 'stream/sessions', sessions: [LIVE] });
    cards()[0].click();
    assert.notEqual(focused(), one(root, '.composer-input'));
    await send({ type: 'route/changed', value: { view: 'session', id: 's1' } });
    assert.equal(focused(), one(root, '.composer-input'));
    one(root, '.row-menu-button').focus();
    cards()[0].click();
    assert.equal(focused(), one(root, '.composer-input'));
    assert.deepEqual(
      calls.filter((call) => call.startsWith('openSession')),
      ['openSession ["s1"]', 'openSession ["s1"]'],
    );
  });

  it('puts the focus in the message box once the overlay that opened a session has closed', async () => {
    const OTHER = summary({ id: 's2', cwd: '/work/app', title: 'Other one' });
    answers.startIn = null;

    /** @type {Record<string, {overlay: 'switcher'|'picker', open: () => Promise<void>, route: Action}>} */
    const cases = {
      'session picked in the switcher': {
        overlay: 'switcher',
        open: async () => {
          all(root, '.switcher-option')[1].click();
        },
        route: { type: 'route/changed', value: { view: 'session', id: 's2' } },
      },
      'session started from the picker': {
        overlay: 'picker',
        open: async () => {
          const path = one(root, '#picker-path');
          path.value = '/work/app';
          path.dispatchEvent(fakeEvent('input'));
          one(root, 'form.picker').dispatchEvent(fakeEvent('submit'));
          await pause();
        },
        route: { type: 'route/changed', value: { view: 'session', id: 's2' } },
      },
      'new session shortcut over the picker': {
        overlay: 'picker',
        open: async () => {
          app.handle('newSession');
        },
        route: { type: 'route/changed', value: { view: 'session', id: 's2' } },
      },
    };

    for (const [name, { overlay, open, route }] of Object.entries(cases)) {
      await send({ type: 'stream/sessions', sessions: [LIVE, OTHER] }, ...openLive.slice(1), {
        type: 'ui/open',
        name: overlay,
        open: true,
      });
      await open();
      await send({ type: 'ui/open', name: overlay, open: false }, route);
      assert.equal(focused(), one(root, '.composer-input'), name);
      document.body.focus();
    }
  });

  it('signs out from the sidebar', async () => {
    await send();
    one(root, '.sign-out').click();
    assert.deepEqual(calls, ['signOut []']);
  });
});

describe('screens of the app', () => {
  it('shows the login screen with the reason the last attempt failed', async () => {
    await send({ type: 'boot/login', error: 'This login link expired' });
    assert.equal(one(root, '.error-text').textContent, 'This login link expired');
    assert.equal(root.querySelector('.sidebar'), null);
  });

  it('keeps the page behind a dialog from taking focus or clicks', async () => {
    await send({ type: 'ui/open', name: 'help', open: true });
    const behind = [one(root, '.sidebar'), one(root, '.main')];
    assert.ok(behind.every((node) => node.inert === true));
    await send({ type: 'ui/open', name: 'help', open: false });
    assert.ok(behind.every((node) => node.inert === false));
  });

  it('asks for a reload when the server runs another version', async () => {
    await send({ type: 'stream/hello', bootId: 'b', protocol: 999, version: '1' });
    const banner = one(root, '.connection-banner');
    assert.equal(banner.hidden, false);
    assert.match(banner.textContent, /out of date/);
    const reload = all(banner, 'button').find((button) => button.textContent === 'Reload');
    reload.click();
    assert.deepEqual(calls, ['reload []']);
  });
});
