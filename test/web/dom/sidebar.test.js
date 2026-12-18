import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { pastSession, summary } from '../helpers/events.js';
import { all, fakeEvent, focused, installDom, one } from './dom.js';
import { INFO, run } from './state.js';

installDom();
const { createSidebar } = await import('../../../src/web/js/ui/sidebar.js');

/** @typedef {import('../../../src/protocol.js').PastSession} PastSession */
/** @typedef {import('../../../src/web/js/lib/store.js').Action} Action */

const PAST = pastSession({ id: 'p1', title: 'Fix the flaky test', cwd: '/work/app' });
const ARCHIVED = pastSession({ id: 'p2', title: 'Old idea', cwd: '/work/app', archived: true });
const OTHER = pastSession({ id: 'p3', title: 'Other project', cwd: '/work/other' });

/** @type {ReturnType<typeof createSidebar>} */
let sidebar;
/** @type {string[]} */
let calls;

/**
 * @param {PastSession[]} items
 * @param {Action[]} [extra]
 */
function stateOf(items, extra = []) {
  return run([
    { type: 'info/loaded', info: INFO, preferredMode: null },
    {
      type: 'stream/sessions',
      sessions: [summary({ id: 's1', cwd: '/work/app', title: 'Live one' })],
    },
    ...extra,
    {
      type: 'past/loaded',
      cwd: null,
      archived: extra.some((action) => action.type === 'archived/changed'),
      items,
      hasMore: false,
      nextOffset: items.length,
      append: false,
    },
  ]);
}

/** @param {PastSession[]} items @param {Action[]} [extra] */
function show(items, extra = []) {
  sidebar.update(stateOf(items, extra), 0);
}

const triggers = () => all(sidebar.el, '.row-menu-button');
const trigger = (/** @type {string} */ sessionId) =>
  triggers().find((button) => button.dataset.session === sessionId);
const menu = () => one(sidebar.el, '.row-menu');
const items = () => all(menu(), 'button');
/** @param {string} sessionId */
const openMenu = (sessionId) => trigger(sessionId).click();

/** @param {string} key */
const pressInMenu = (key) => {
  const event = fakeEvent('keydown', { key, stopPropagation: () => calls.push('stopped') });
  menu().dispatchEvent(event);
  return event;
};

beforeEach(() => {
  installDom();
  calls = [];
  sidebar = createSidebar({
    onNew: () => {},
    onOpen: (sessionId) => calls.push(`open ${sessionId}`),
    onMore: () => {},
    onFilter: () => {},
    onShowArchived: (show) => calls.push(`archived ${show}`),
    onArchive: (item, archived) => calls.push(`${archived ? 'archive' : 'unarchive'} ${item.id}`),
    onDelete: (item) => calls.push(`delete ${item.id}`),
    onRename: (sessionId) => calls.push(`rename ${sessionId}`),
    onClose: (sessionId) => calls.push(`close ${sessionId}`),
    onCleanup: (cwd) => calls.push(`cleanup ${cwd}`),
    onSignOut: () => calls.push('sign out'),
    onTheme: (theme) => calls.push(`theme ${theme}`),
    onFold: (cwd) => calls.push(`fold ${cwd}`),
    onResize: (width) => calls.push(`resize ${width}`),
    onResizeEnd: () => calls.push('resize end'),
  });
  show([PAST, ARCHIVED, OTHER]);
});

describe('row menu', () => {
  it('gives every row a menu button a keyboard can reach', () => {
    assert.deepEqual(
      triggers().map((button) => button.dataset.session),
      ['s1', 'p1', 'p2', 'p3'],
    );
    for (const button of triggers()) {
      assert.equal(button.tagName, 'BUTTON');
      assert.equal(button.getAttribute('type'), 'button');
      assert.equal(button.hasAttribute('tabindex'), false);
      assert.equal(button.getAttribute('aria-haspopup'), 'menu');
      assert.equal(button.getAttribute('aria-expanded'), 'false');
    }
    assert.equal(trigger('p1').getAttribute('aria-label'), 'Actions for Fix the flaky test');
  });

  it('only offers Rename and Close for a live session, so it cannot be archived or deleted from the list', () => {
    openMenu('s1');
    assert.deepEqual(
      items().map((item) => item.textContent),
      ['Rename', 'Close'],
    );
    items()[0].click();
    assert.deepEqual(calls, ['rename s1']);
    assert.equal(menu().hidden, true);
  });

  it('closes a live session from its menu', () => {
    openMenu('s1');
    items()[1].click();
    assert.deepEqual(calls, ['close s1']);
    assert.equal(menu().hidden, true);
  });

  it('closes the menu of a live session when it leaves the list', () => {
    openMenu('s1');
    sidebar.update(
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
      ]),
      0,
    );
    assert.equal(menu().hidden, true);
  });

  it('stays closed until asked and does not open the session', () => {
    assert.equal(menu().hidden, true);
    openMenu('p1');
    assert.equal(menu().hidden, false);
    assert.deepEqual(calls, []);
    assert.equal(trigger('p1').getAttribute('aria-expanded'), 'true');
  });

  it('offers Rename, Archive and Delete for a session, with focus on the first', () => {
    openMenu('p1');
    assert.deepEqual(
      items().map((item) => item.textContent),
      ['Rename', 'Archive', 'Delete…'],
    );
    assert.equal(focused(), items()[0]);
    assert.equal(items()[2].className, 'menu-item menu-danger');
    assert.equal(menu().getAttribute('role'), 'menu');
    assert.deepEqual(
      items().map((item) => item.getAttribute('role')),
      ['menuitem', 'menuitem', 'menuitem'],
    );
  });

  it('offers Unarchive for an archived session', () => {
    openMenu('p2');
    assert.deepEqual(
      items().map((item) => item.textContent),
      ['Rename', 'Unarchive', 'Delete…'],
    );
  });

  /** @type {Record<string, [string, number, string]>} */
  const choices = {
    renames: ['p1', 0, 'rename p1'],
    archives: ['p1', 1, 'archive p1'],
    unarchives: ['p2', 1, 'unarchive p2'],
    'asks to delete': ['p1', 2, 'delete p1'],
    'asks to delete an archived session': ['p2', 2, 'delete p2'],
  };
  for (const [name, [sessionId, index, want]] of Object.entries(choices)) {
    it(`${name}, closes the menu and returns focus to its button`, () => {
      openMenu(sessionId);
      items()[index].click();
      assert.deepEqual(calls, [want]);
      assert.equal(menu().hidden, true);
      assert.equal(trigger(sessionId).getAttribute('aria-expanded'), 'false');
      assert.equal(focused(), trigger(sessionId));
    });
  }

  it('closes on Escape without letting the key interrupt the session', () => {
    openMenu('p1');
    pressInMenu('Escape');
    assert.deepEqual(calls, ['stopped']);
    assert.equal(menu().hidden, true);
    assert.equal(focused(), trigger('p1'));
  });

  it('closes on Tab and leaves focus on its button', () => {
    openMenu('p1');
    pressInMenu('Tab');
    assert.equal(menu().hidden, true);
    assert.equal(focused(), trigger('p1'));
  });

  /** @type {Record<string, [number, string, number]>} */
  const moves = {
    'down moves on': [0, 'ArrowDown', 1],
    'down wraps to the first': [2, 'ArrowDown', 0],
    'up wraps to the last': [0, 'ArrowUp', 2],
    'up moves back': [1, 'ArrowUp', 0],
    'Home jumps to the first': [2, 'Home', 0],
    'End jumps to the last': [0, 'End', 2],
  };
  for (const [name, [from, key, target]] of Object.entries(moves)) {
    it(`arrow keys: ${name}`, () => {
      openMenu('p1');
      items()[from].focus();
      const event = pressInMenu(key);
      assert.equal(focused(), items()[target]);
      assert.equal(event.defaultPrevented, true);
    });
  }

  it('closes on the second press of its own button', () => {
    openMenu('p1');
    openMenu('p1');
    assert.equal(menu().hidden, true);
    assert.equal(focused(), trigger('p1'));
  });

  it('moves to another row when that row opens its menu', () => {
    openMenu('p1');
    openMenu('p3');
    assert.equal(trigger('p1').getAttribute('aria-expanded'), 'false');
    assert.equal(trigger('p3').getAttribute('aria-expanded'), 'true');
    items()[2].click();
    assert.deepEqual(calls, ['delete p3']);
  });

  it('closes when the user presses anywhere else, but not inside the menu or on its button', () => {
    openMenu('p1');
    document.dispatchEvent(fakeEvent('pointerdown', { target: items()[0] }));
    document.dispatchEvent(fakeEvent('pointerdown', { target: trigger('p1') }));
    assert.equal(menu().hidden, false);
    document.dispatchEvent(fakeEvent('pointerdown', { target: document.body }));
    assert.equal(menu().hidden, true);
  });

  it('closes when its session leaves the list', () => {
    openMenu('p1');
    show([ARCHIVED, OTHER]);
    assert.equal(menu().hidden, true);
  });

  it('closes when its session changes archived state elsewhere', () => {
    openMenu('p1');
    show([{ ...PAST, archived: true }, ARCHIVED, OTHER]);
    assert.equal(menu().hidden, true);
  });

  it('stays open across an update that leaves its session alone', () => {
    openMenu('p1');
    show([PAST, ARCHIVED, OTHER]);
    assert.equal(menu().hidden, false);
    assert.equal(trigger('p1').getAttribute('aria-expanded'), 'true');
  });
});

describe('archived sessions', () => {
  it('shows the toggle off by default and reports a change', () => {
    const toggle = one(sidebar.el, 'input[name="show-archived"]');
    assert.equal(toggle.checked, false);
    assert.equal(toggle.parentNode.textContent, 'Show archived');
    toggle.checked = true;
    toggle.dispatchEvent(fakeEvent('change'));
    assert.deepEqual(calls, ['archived true']);
  });

  it('reflects the setting in the store', () => {
    show([PAST], [{ type: 'archived/changed', show: true }]);
    assert.equal(one(sidebar.el, 'input[name="show-archived"]').checked, true);
  });

  it('mutes archived rows and marks them', () => {
    const rows = all(sidebar.el, '.session-row').slice(1);
    assert.deepEqual(
      rows.map((row) => row.className),
      ['session-row', 'session-row is-archived', 'session-row'],
    );
    assert.equal(all(rows[1], '.chip')[0].textContent, 'archived');
    assert.equal(all(rows[0], '.chip').length, 0);
  });

  it('updates a row when its archived state changes', () => {
    show([{ ...PAST, archived: true }, ARCHIVED, OTHER]);
    assert.equal(all(sidebar.el, '.session-row')[1].className, 'session-row is-archived');
  });
});

describe('clean up entries', () => {
  it('sits at the top of the sidebar and starts with every project', () => {
    const entry = all(sidebar.el, 'button').find((button) => button.textContent === 'Clean up…');
    assert.ok(entry);
    const buttons = all(sidebar.el, 'button');
    assert.equal(buttons.indexOf(entry) < buttons.indexOf(triggers()[0]), true);
    entry.click();
    assert.deepEqual(calls, ['cleanup null']);
  });

  it('starts with the project the list is filtered to', () => {
    sidebar.update(
      run([{ type: 'filter/changed', cwd: '/work/other' }], stateOf([PAST, OTHER])),
      0,
    );
    all(sidebar.el, 'button')
      .find((button) => button.textContent === 'Clean up…')
      .click();
    assert.deepEqual(calls, ['cleanup /work/other']);
  });

  it('is also reachable from every project group', () => {
    const buttons = all(sidebar.el, '.group-action');
    assert.deepEqual(
      buttons.map((button) => button.getAttribute('aria-label')),
      ['Clean up app', 'Clean up other'],
    );
    buttons[1].click();
    buttons[0].click();
    assert.deepEqual(calls, ['cleanup /work/other', 'cleanup /work/app']);
  });
});

/**
 * @param {import('../../../src/protocol.js').SessionSummary[]} sessions
 * @param {PastSession[]} [past]
 */
const stateWithSessions = (sessions, past = []) =>
  run([
    { type: 'info/loaded', info: INFO, preferredMode: null },
    { type: 'stream/sessions', sessions },
    {
      type: 'past/loaded',
      cwd: null,
      archived: false,
      items: past,
      hasMore: false,
      nextOffset: past.length,
      append: false,
    },
  ]);

const rowOf = (/** @type {string} */ sessionId) =>
  all(sidebar.el, '.row-button').find((button) => button.dataset.session === sessionId);
const headings = () => all(sidebar.el, '.project-heading').map((node) => node.textContent);

describe('live session rows', () => {
  it('shows at most one dot, for the state that matters most, and unread cards in bold, named in text', () => {
    /** @type {Record<string, {status: import('../../../src/protocol.js').SessionStatus, unread: boolean, kind: string|null, label: string|null}>} */
    const cases = {
      'a failure, even unread': { status: 'failed', unread: true, kind: 'failed', label: 'Failed' },
      'an approval, even unread': {
        status: 'awaiting',
        unread: true,
        kind: 'awaiting',
        label: 'Waiting for your approval',
      },
      'a running turn': { status: 'running', unread: false, kind: 'running', label: 'Working' },
      'background work': {
        status: 'background',
        unread: false,
        kind: 'background',
        label: 'Working in the background',
      },
      'a finished turn not read yet': {
        status: 'idle',
        unread: true,
        kind: 'unread',
        label: 'Finished, not read yet',
      },
      'an idle session already read, without a dot': {
        status: 'idle',
        unread: false,
        kind: null,
        label: null,
      },
    };
    for (const [name, { status, unread, kind, label }] of Object.entries(cases)) {
      sidebar.update(
        run(
          unread ? [{ type: 'attention/add', ids: ['s1'] }] : [],
          stateWithSessions([summary({ id: 's1', status })]),
        ),
        0,
      );
      const dots = all(rowOf('s1'), 'span').filter((node) =>
        String(node.className).includes('status-dot'),
      );
      assert.deepEqual(
        dots.map((dot) => [dot.className, one(dot, '.sr-only').textContent]),
        kind === null ? [] : [[`status-dot dot-${kind}`, label]],
        name,
      );
      assert.equal(rowOf('s1').classList.contains('is-unread'), unread, name);
      assert.equal(rowOf('s1').classList.contains('is-awaiting'), status === 'awaiting', name);
      assert.equal(
        all(one(rowOf('s1'), '.row-title'), '.sr-only')
          .map((node) => node.textContent)
          .join(''),
        unread && status !== 'idle' ? ', unread' : '',
        name,
      );
    }
  });
});

describe('session cards', () => {
  const LIVE = summary({
    id: 's1',
    model: 'claude-opus-5-5',
    permissionMode: 'acceptEdits',
    gitBranch: 'feat/cards',
    context: { percentage: 42, totalTokens: 84_000, maxTokens: 200_000, autoCompact: true },
    costUsd: 1.5,
    turns: 3,
  });
  const PAST_CARD = pastSession({
    id: 'p1',
    gitBranch: 'main',
    createdAt: 0,
    recentlyActive: true,
  });
  /** @type {Action[]} */
  const MODELS = [
    {
      type: 'stream/models',
      sessionId: 's1',
      models: [
        {
          value: 'opus',
          resolved: 'claude-opus-5-5',
          name: 'Opus 5.5',
          description: '',
          efforts: [],
        },
      ],
    },
  ];
  /** @param {Action[]} actions */
  const showCards = (actions = [], live = LIVE) =>
    sidebar.update(
      run(actions, stateWithSessions([live], [PAST_CARD, pastSession({ id: 'p3' })])),
      0,
    );
  /** @param {string} sessionId */
  const details = (sessionId) =>
    all(rowOf(sessionId), '.card-meta').map((line) => line.textContent);

  it('shows the details of each session, without the recently active chip', () => {
    const cases = {
      'live card': {
        sessionId: 's1',
        wanted: ['Opus 5.5Accept editsfeat/cards', '$1.503 turns'],
      },
      'past card': { sessionId: 'p1', wanted: ['main'] },
      'past card with nothing to add': { sessionId: 'p3', wanted: [] },
    };
    for (const [name, { sessionId, wanted }] of Object.entries(cases)) {
      showCards(MODELS);
      assert.deepEqual(details(sessionId), wanted, name);
    }
  });

  it('gives the full title of each card as a tooltip, invisible characters revealed', () => {
    const cases = {
      'live card': { sessionId: 's1', title: 'A long live title', wanted: 'A long live title' },
      'past card': { sessionId: 'p3', title: 'Hidden\u200Bmark', wanted: 'Hidden⟨U+200B⟩mark' },
    };
    for (const [name, { sessionId, title, wanted }] of Object.entries(cases)) {
      sidebar.update(
        stateWithSessions([{ ...LIVE, title }], [pastSession({ id: 'p3', title })]),
        0,
      );
      assert.equal(one(rowOf(sessionId), '.row-title').getAttribute('title'), wanted, name);
    }
  });

  it('falls back to the reported model when Claude Code has not listed its models', () => {
    showCards();
    assert.ok(details('s1')[0].startsWith('claude-opus-5-5'));
  });

  it('labels the context meter of a live card', () => {
    showCards();
    const meter = one(rowOf('s1'), '.context-meter');
    assert.equal(meter.getAttribute('data-level'), 'ok');
    assert.equal(meter.getAttribute('aria-label'), '42% of the context used (84K of 200K tokens)');
  });

  it('counts the queued messages of a live card, and shows nothing when none wait', () => {
    showCards();
    assert.equal(rowOf('s1').querySelector('.queued-marker'), null);
    showCards([], { ...LIVE, queued: 2 });
    const marker = one(rowOf('s1'), '.queued-marker');
    assert.equal(marker.getAttribute('title'), '2 queued');
    assert.equal(marker.textContent, '2 queued');
  });

  it('redraws a card when a detail changes', () => {
    showCards();
    showCards([], { ...LIVE, costUsd: 2.25 });
    assert.equal(details('s1')[1], '$2.253 turns');
  });
});

describe('sidebar structure', () => {
  it('tells the sidebar landmark apart from the sessions navigation', () => {
    assert.equal(sidebar.el.tagName, 'ASIDE');
    assert.equal(sidebar.el.getAttribute('aria-label'), 'Sidebar');
    assert.equal(one(sidebar.el, 'nav').getAttribute('aria-label'), 'Sessions');
  });

  it('signs out from its footer', () => {
    one(sidebar.el, '.sign-out').click();
    assert.deepEqual(calls, ['sign out']);
  });

  it('shows the connection in text', () => {
    sidebar.update(
      run([{ type: 'stream/state', state: 'reconnecting' }], stateWithSessions([])),
      0,
    );
    assert.match(one(sidebar.el, '.sidebar-conn').textContent, /Reconnecting/);
  });

  it('shows where the server runs with an icon next to its name', () => {
    const hostIcon = () => one(sidebar.el, '.host-icon');
    sidebar.update(run([]), 0);
    assert.equal(hostIcon().hidden, true);

    /** @type {Record<string, [boolean, string, string]>} */
    const cases = {
      remote: [true, '.icon-server', 'devbox, remote'],
      local: [false, '.icon-laptop', 'devbox, local'],
    };
    for (const [name, [remote, selector, title]] of Object.entries(cases)) {
      sidebar.update(
        run([{ type: 'info/loaded', info: { ...INFO, remote }, preferredMode: null }]),
        0,
      );
      assert.equal(hostIcon().hidden, false, name);
      assert.equal(all(hostIcon(), selector).length, 1, name);
      assert.equal(one(sidebar.el, '.sidebar-host').title, title, name);
    }
  });
});

describe('resize handle', () => {
  const handle = () => one(sidebar.el, '.sidebar-resizer');
  /**
   * @param {string} type
   * @param {Record<string, unknown>} props
   */
  const point = (type, props) =>
    handle().dispatchEvent(fakeEvent(type, { pointerId: 1, button: 0, clientX: 0, ...props }));
  const widen = (/** @type {number} */ width) => show([PAST], [{ type: 'sidebar/resized', width }]);

  it('is a separator a keyboard can reach, which tells the current width and its limits', () => {
    assert.deepEqual(
      [
        'role',
        'tabindex',
        'aria-orientation',
        'aria-valuenow',
        'aria-valuemin',
        'aria-valuemax',
      ].map((name) => handle().getAttribute(name)),
      ['separator', '0', 'vertical', '272', '200', '480'],
    );
    widen(320);
    assert.equal(handle().getAttribute('aria-valuenow'), '320');
  });

  it('drags from the width it started at, holding the pointer until it lets go', () => {
    widen(320);
    point('pointerdown', { clientX: 330 });
    assert.equal(handle().capturedPointer, 1);
    assert.equal(handle().classList.contains('is-dragging'), true);
    point('pointermove', { clientX: 360 });
    widen(350);
    point('pointermove', { clientX: 300 });
    point('lostpointercapture', {});
    point('pointermove', { clientX: 400 });
    point('lostpointercapture', {});
    assert.deepEqual(calls, ['resize 350', 'resize 290', 'resize end']);
    assert.equal(handle().classList.contains('is-dragging'), false);
  });

  it('ignores other mouse buttons and other pointers', () => {
    point('pointerdown', { button: 2 });
    point('pointermove', { clientX: 50 });
    assert.equal(handle().capturedPointer, null);
    point('pointerdown', {});
    point('pointermove', { pointerId: 2, clientX: 50 });
    assert.deepEqual(calls, []);
  });

  it('steps with the left and right arrows and leaves the other keys alone', () => {
    /** @type {Record<string, [Record<string, unknown>, string[]]>} */
    const cases = {
      'narrower on the left arrow': [{ key: 'ArrowLeft' }, ['resize 256', 'resize end']],
      'wider on the right arrow': [{ key: 'ArrowRight' }, ['resize 288', 'resize end']],
      'nothing on another key': [{ key: 'ArrowUp' }, []],
      'nothing on the browser Back': [{ key: 'ArrowLeft', altKey: true }, []],
      'nothing with Control': [{ key: 'ArrowRight', ctrlKey: true }, []],
      'nothing with Command': [{ key: 'ArrowLeft', metaKey: true }, []],
    };
    for (const [name, [keys, expected]] of Object.entries(cases)) {
      calls = [];
      const event = fakeEvent('keydown', keys);
      handle().dispatchEvent(event);
      assert.deepEqual(calls, expected, name);
      assert.equal(event.defaultPrevented, expected.length > 0, name);
    }
  });

  it('goes back to the default width on a double click', () => {
    widen(400);
    handle().dispatchEvent(fakeEvent('dblclick'));
    assert.deepEqual(calls, ['resize 272', 'resize end']);
  });
});

describe('keyed rows', () => {
  const first = summary({ id: 's1', cwd: '/work/app', title: 'One', lastActivityAt: 1 });
  const second = summary({ id: 's2', cwd: '/work/app', title: 'Two', lastActivityAt: 1 });

  it('keeps the rows of sessions that did not change', () => {
    sidebar.update(stateWithSessions([first, second]), 0);
    const before = [rowOf('s1'), rowOf('s2')];
    sidebar.update(stateWithSessions([first, { ...second, title: 'Two renamed' }]), 0);
    assert.equal(rowOf('s1'), before[0]);
    assert.notEqual(rowOf('s2'), before[1]);
    assert.match(rowOf('s2').textContent, /Two renamed/);
  });

  it('keeps the group when a session joins it', () => {
    sidebar.update(stateWithSessions([first]), 0);
    const group = one(sidebar.el, '.project-group');
    const row = rowOf('s1');
    sidebar.update(stateWithSessions([first, second]), 0);
    assert.equal(one(sidebar.el, '.project-group'), group);
    assert.equal(rowOf('s1'), row);
  });

  it('gives focus back to the row it was on, when that row is rebuilt', () => {
    sidebar.update(stateWithSessions([first, second]), 0);
    rowOf('s2').focus();
    sidebar.update(stateWithSessions([first, { ...second, title: 'Two renamed' }]), 0);
    assert.equal(focused(), rowOf('s2'));
  });

  it('gives focus back to the menu button of a past row that is rebuilt', () => {
    show([PAST]);
    trigger('p1').focus();
    show([{ ...PAST, title: 'Renamed' }]);
    assert.equal(focused(), trigger('p1'));
  });

  it('does not reorder projects while focus is inside the list', () => {
    const app = summary({ id: 's1', cwd: '/work/app', lastActivityAt: 1 });
    const other = summary({ id: 's2', cwd: '/work/other', lastActivityAt: 5 });
    sidebar.update(stateWithSessions([app, other]), 0);
    assert.deepEqual(headings(), ['other', 'app']);
    rowOf('s1').focus();
    sidebar.update(stateWithSessions([{ ...app, lastActivityAt: 10 }, other]), 0);
    assert.deepEqual(headings(), ['other', 'app']);
    assert.equal(focused(), rowOf('s1'));
  });

  it('reorders projects once focus leaves the list', () => {
    const app = summary({ id: 's1', cwd: '/work/app', lastActivityAt: 1 });
    const other = summary({ id: 's2', cwd: '/work/other', lastActivityAt: 5 });
    sidebar.update(stateWithSessions([app, other]), 0);
    sidebar.update(stateWithSessions([{ ...app, lastActivityAt: 10 }, other]), 0);
    assert.deepEqual(headings(), ['app', 'other']);
  });

  it('still adds a project that appears while focus is inside the list', () => {
    const app = summary({ id: 's1', cwd: '/work/app', lastActivityAt: 1 });
    sidebar.update(stateWithSessions([app]), 0);
    rowOf('s1').focus();
    sidebar.update(
      stateWithSessions([app, summary({ id: 's3', cwd: '/work/new', lastActivityAt: 99 })]),
      0,
    );
    assert.deepEqual(headings(), ['app', 'new']);
  });
});

describe('folding', () => {
  const toggleOf = (/** @type {string} */ label) =>
    all(sidebar.el, '.project-toggle').find((button) => button.textContent.startsWith(label));
  const listOf = (/** @type {string} */ label) =>
    one(sidebar.el, `#${toggleOf(label).getAttribute('aria-controls')}`);
  const sessions = [
    summary({ id: 's1', cwd: '/work/app', status: 'awaiting' }),
    summary({ id: 's2', cwd: '/work/app', status: 'running' }),
    summary({ id: 's3', cwd: '/work/app', status: 'running' }),
    summary({ id: 's4', cwd: '/work/app', status: 'idle' }),
    summary({ id: 's5', cwd: '/work/app', status: 'idle' }),
    summary({ id: 's6', cwd: '/work/other' }),
  ];
  /**
   * @param {string[]} folded
   * @param {Action[]} [extra]
   */
  const showFolded = (folded, extra = []) =>
    sidebar.update(
      run(
        [{ type: 'attention/add', ids: ['s4'] }, { type: 'folded/changed', folded }, ...extra],
        stateWithSessions(sessions),
      ),
      0,
    );

  it('reports the project of a heading that is pressed, and shows its sessions until folded', () => {
    showFolded([]);
    toggleOf('app').click();
    assert.deepEqual(calls, ['fold /work/app']);
    assert.equal(toggleOf('app').getAttribute('aria-expanded'), 'true');
    assert.equal(listOf('app').hidden, false);
    assert.equal(one(toggleOf('app'), '.fold-status').textContent, '');
  });

  it('hides the sessions of a folded project and sums up their states, most urgent first', () => {
    showFolded(['/work/app']);
    assert.equal(toggleOf('app').getAttribute('aria-expanded'), 'false');
    assert.equal(listOf('app').hidden, true);
    assert.equal(listOf('other').hidden, false);
    assert.deepEqual(
      all(toggleOf('app'), '.status-dot').map((dot) => dot.className),
      ['status-dot dot-awaiting', 'status-dot dot-running', 'status-dot dot-unread'],
    );
    assert.deepEqual(
      all(toggleOf('app'), '.sr-only').map((node) => node.textContent),
      [', 1 Waiting for your approval', ', 2 Working', ', 1 Finished, not read yet'],
    );
    assert.match(all(toggleOf('app'), '.fold-count')[1].textContent, /^2/);
  });

  it('marks a folded project that holds the session on screen', () => {
    /** @type {Record<string, {folded: string[], selected: string, current: boolean}>} */
    const cases = {
      'folded with the session on screen': { folded: ['/work/app'], selected: 's2', current: true },
      'unfolded with the session on screen': { folded: [], selected: 's2', current: false },
      'folded with another session on screen': {
        folded: ['/work/app'],
        selected: 's6',
        current: false,
      },
    };
    for (const [name, { folded, selected, current }] of Object.entries(cases)) {
      showFolded(folded, [{ type: 'route/changed', route: { view: 'session', id: selected } }]);
      assert.equal(toggleOf('app').classList.contains('is-current'), current, name);
    }
  });

  it('keeps the heading and its focus when the project folds and unfolds', () => {
    showFolded([]);
    const toggle = toggleOf('app');
    toggle.focus();
    showFolded(['/work/app']);
    showFolded([]);
    assert.equal(toggleOf('app'), toggle);
    assert.equal(focused(), toggle);
  });
});

describe('theme', () => {
  const themeSelect = () => /** @type {HTMLSelectElement} */ (one(sidebar.el, '.theme-select'));
  const brand = () => one(one(sidebar.el, '.sidebar-head'), '.wordmark-small');

  it('offers Default and the themes of the server in the footer, and reports a pick', () => {
    show([PAST]);
    assert.deepEqual(
      all(themeSelect(), 'option').map((option) => `${option.value} ${option.textContent}`),
      ['default Default', 'hud HUD', 'snow Snow'],
    );
    assert.ok(one(sidebar.el, '.sidebar-foot').contains(themeSelect()));
    themeSelect().value = 'snow';
    themeSelect().dispatchEvent(fakeEvent('change'));
    assert.deepEqual(calls, ['theme snow']);
  });

  it('offers only Default before the server info arrives', () => {
    sidebar.update(run([{ type: 'theme/changed', theme: 'hud' }]), 0);
    assert.deepEqual(
      all(themeSelect(), 'option').map((option) => option.value),
      ['default'],
    );
    assert.equal(themeSelect().value, 'default');
    assert.equal(brand().textContent, 'pitwall');
  });

  const cases = [
    { theme: 'default', picked: 'default', text: 'pitwall' },
    { theme: 'hud', picked: 'hud', text: 'JARVIS' },
    { theme: 'snow', picked: 'snow', text: 'pitwall' },
    { theme: 'gone', picked: 'default', text: 'pitwall' },
  ];
  for (const { theme, picked, text } of cases) {
    it(`shows ${picked} as picked and names the product ${text} with the ${theme} theme`, () => {
      show([PAST], [{ type: 'theme/changed', theme }]);
      assert.equal(themeSelect().value, picked);
      assert.equal(brand().textContent, text);
      assert.equal(all(one(sidebar.el, '.sidebar-head'), 'button').length, 1);
    });
  }

  it('links the product name to the home view', () => {
    show([PAST]);
    assert.equal(brand().tagName, 'A');
    assert.equal(brand().getAttribute('href'), '#/');
  });
});

describe('plan quota', () => {
  const HOUR = 3_600_000;
  /**
   * @param {import('../../../src/protocol.js').PlanQuota | null} quota
   * @param {number} now
   */
  const showQuota = (quota, now) =>
    sidebar.update(stateOf([], [{ type: 'stream/sessions', sessions: [], quota }]), now);
  const block = () => one(sidebar.el, '.quota');
  const rows = () =>
    all(block(), '.quota-row').map((row) => {
      const meter = /** @type {HTMLProgressElement} */ (one(row, '.quota-meter'));
      return [
        one(row, '.quota-label').textContent,
        Number(meter.value),
        meter.dataset.level,
        one(row, '.quota-percent').textContent,
        one(row, '.quota-left').textContent,
        all(row, '.icon-hourglass').length,
      ];
    });
  const quota = {
    fiveHour: { percent: 42, resetsAt: 2 * HOUR + 10 * 60_000 },
    week: { percent: 120, resetsAt: 76 * HOUR },
    models: [],
  };

  it('is hidden without plan limits', () => {
    showQuota(null, 0);
    assert.equal(block().hidden, true);
  });

  it('shows each window with its bar, percent and the time left before its reset', () => {
    showQuota(quota, 0);
    assert.equal(block().hidden, false);
    assert.deepEqual(rows(), [
      ['5h', 42, 'ok', '42%', '2h 10m', 1],
      ['Week', 100, 'danger', '120%', '3d 4h', 1],
    ]);
    assert.match(block().title, /^5 hour limit: 42% used, resets in 2h 10m/);
  });

  it('counts down with the clock, and a window past its reset reads 0 until the next read', () => {
    showQuota(quota, HOUR);
    assert.equal(rows()[0][4], '1h 10m');
    showQuota(quota, 3 * HOUR);
    assert.deepEqual(rows()[0], ['5h', 0, 'ok', '0%', '', 0]);
  });
});
