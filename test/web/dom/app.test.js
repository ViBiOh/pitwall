import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { pastSession, summary } from '../helpers/events.js';
import { all, fakeEvent, installDom, one, pause } from './dom.js';
import { INFO, run } from './state.js';

installDom();
const { createApp } = await import('../../../src/web/js/ui/app.js');
const { createStore, reducer } = await import('../../../src/web/js/lib/store.js');
const { resolveKey } = await import('../../../src/web/js/lib/keymap.js');

/** @typedef {import('../../../src/web/js/lib/store.js').Action} Action */
/** @typedef {import('../../../src/web/js/lib/store.js').AppState} AppState */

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

describe('dialogs in the app', () => {
  it('closes a dialog on Escape before anything else behind it', async () => {
    await send(
      { type: 'ui/picker', open: true },
      { type: 'ui/dialog', dialog: { kind: 'cleanup', cwd: null } },
    );
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, true);
    calls.length = 0;
    pressEscape();
    assert.deepEqual(calls, ['closeDialog []']);
  });

  it('counts a dialog as an open overlay so Escape never interrupts the session', async () => {
    await send({ type: 'ui/dialog', dialog: { kind: 'cleanup', cwd: null } });
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, true);
    await send({ type: 'ui/dialog', dialog: null });
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, false);
  });

  it('closes the terminal popover on Escape instead of interrupting a running session', async () => {
    await send(
      { type: 'stream/sessions', sessions: [summary({ id: 's1', status: 'running' })] },
      { type: 'route/changed', route: { view: 'session', id: 's1' } },
      { type: 'ui/terminal', open: true },
    );
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, true);
    calls.length = 0;
    pressEscape();
    assert.deepEqual(calls, ['setTerminal [false]']);
  });

  it('closes the compact popover on Escape instead of interrupting a running session', async () => {
    await send(
      { type: 'stream/sessions', sessions: [summary({ id: 's1', status: 'running' })] },
      { type: 'route/changed', route: { view: 'session', id: 's1' } },
      { type: 'ui/compact', open: true },
    );
    assert.equal(app.keyContext(/** @type {any} */ ({ target: document.body })).overlayOpen, true);
    calls.length = 0;
    pressEscape();
    assert.deepEqual(calls, ['setCompact [false]']);
  });

  it('shows the delete confirmation for the session picked and deletes only on confirm', async () => {
    await send({
      type: 'ui/dialog',
      dialog: { kind: 'delete', id: 'p1', title: PAST.title, cwd: PAST.cwd },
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
    await send({ type: 'ui/dialog', dialog: { kind: 'cleanup', cwd: null } });
    assert.deepEqual(calls.slice(1), [
      'previewCleanup [{"action":"archive","olderThanDays":30,"dryRun":true}]',
    ]);
  });

  it('tells the dialog how many sessions one cleanup can act on', async () => {
    answers.previewCleanup = { count: 1000 };
    await send({ type: 'ui/dialog', dialog: { kind: 'cleanup', cwd: null } });
    assert.equal(one(root, '.cleanup-count').textContent, '1000+ sessions will be archived');
  });

  it('wires the row menu to the archive and delete actions', async () => {
    await send();
    const trigger = one(root, '.row-menu-button');
    trigger.click();
    const items = all(one(root, '.row-menu'), 'button');
    items[0].click();
    trigger.click();
    all(one(root, '.row-menu'), 'button')[1].click();
    assert.deepEqual(calls, [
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
});

describe('sessions in the app', () => {
  const LIVE = summary({ id: 's1', cwd: '/work/app', title: 'Live one' });

  /** @type {Action[]} */
  const openLive = [
    { type: 'stream/sessions', sessions: [LIVE] },
    { type: 'route/changed', route: { view: 'session', id: 's1' } },
  ];

  it('shows the plan of the open session right above the message box', async () => {
    await send(...openLive, {
      type: 'stream/plan',
      sessionId: 's1',
      items: [{ id: '1', content: 'Write', activeForm: 'Writing', status: 'in_progress' }],
    });
    const strip = one(root, '.plan-strip');
    assert.equal(strip.hidden, false);
    const siblings = strip.parentNode.childNodes;
    assert.equal(siblings[siblings.indexOf(strip) + 1], one(root, '.composer'));
  });

  it('hides the plan strip for a session without a plan', async () => {
    await send(...openLive);
    assert.equal(one(root, '.plan-strip').hidden, true);
  });

  it('shows the plan progress on the row of the live session', async () => {
    await send(
      {
        type: 'stream/sessions',
        sessions: [{ ...LIVE, plan: { done: 3, total: 7, current: null } }],
      },
      { type: 'route/changed', route: { view: 'home' } },
    );
    assert.match(one(root, '.plan-badge').textContent, /^3\/7/);
  });

  it('opens the next and the previous session in the order the sidebar lists them', async () => {
    await send(...openLive);
    calls.length = 0;
    app.handle('nextSession');
    app.handle('previousSession');
    assert.deepEqual(calls, ['openSession ["p1"]', 'openSession ["p1"]']);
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
    assert.equal(one(root, '.login-error').textContent, 'This login link expired');
    assert.equal(root.querySelector('.sidebar'), null);
  });

  it('keeps the page behind a dialog from taking focus or clicks', async () => {
    await send({ type: 'ui/help', open: true });
    const behind = [one(root, '.sidebar'), one(root, '.main')];
    assert.ok(behind.every((node) => node.inert === true));
    await send({ type: 'ui/help', open: false });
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
