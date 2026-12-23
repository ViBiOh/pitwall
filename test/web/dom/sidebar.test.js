import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DOT_TONES } from '../../../src/web/js/lib/tones.js';
import { twoHarnesses } from '../helpers/server-info.js';
import { pastSession, summary } from '../helpers/wire-events.js';
import { all, fakeEvent, focused, one, toneOf } from './dom.js';
import { INFO, listState, run, withPi } from './state.js';
import { PAST, calls, setupSidebar, show, sidebar, trigger } from './sidebar-harness.js';

/** @typedef {import('../../../src/protocol.js').PastSession} PastSession */
/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */

setupSidebar();

/**
 * @param {import('../../../src/protocol.js').SessionSummary[]} sessions
 * @param {PastSession[]} [past]
 */
const stateWithSessions = (sessions, past = []) => listState({ sessions, items: past });

const rowOf = (/** @type {string} */ sessionId) =>
  all(sidebar.el, '.row-button').find((button) => button.dataset.session === sessionId);
const headings = () => all(sidebar.el, '.project-heading').map((node) => node.textContent);

describe('live session rows', () => {
  it('shows at most one dot, for the state that matters most, and unread cards in bold, named in text', () => {
    /** @type {Record<string, {status: import('../../../src/protocol.js').SessionStatus, unread: boolean, kind: import('../../../src/web/js/lib/projects.js').DotKind|null, label: string|null}>} */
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
          unread ? [{ type: 'attention/added', ids: ['s1'] }] : [],
          stateWithSessions([summary({ id: 's1', status })]),
        ),
        0,
      );
      const dots = all(rowOf('s1'), 'span').filter((node) =>
        String(node.className).includes('status-dot'),
      );
      assert.deepEqual(
        dots.map((dot) => [dot.className, one(dot, '.sr-only').textContent]),
        kind === null ? [] : [[`status-dot dot-${kind} tone-${DOT_TONES[kind]}`, label]],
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

  it('names the agent of a past card only when the server offers several', () => {
    const past = [pastSession({ id: 'p1', harness: 'pi' }), pastSession({ id: 'p3' })];
    sidebar.update(stateWithSessions([], past), 0);
    assert.deepEqual([details('p1'), details('p3')], [[], []]);
    const info = twoHarnesses(INFO);
    sidebar.update(
      run([{ type: 'info/loaded', info, preferredMode: null }], stateWithSessions([], past)),
      0,
    );
    assert.deepEqual([details('p1'), details('p3')], [['pi'], ['Claude Code']]);
  });

  it('names the agent of a live card like a past one, only when the server offers several', () => {
    const live = [summary({ id: 's1', harness: 'pi' }), summary({ id: 's2', harness: 'claude' })];
    sidebar.update(stateWithSessions(live), 0);
    const chip = (/** @type {string} */ sessionId) =>
      all(rowOf(sessionId), '.chip').map((node) => node.textContent);
    assert.deepEqual([chip('s1'), chip('s2')], [[], []]);
    sidebar.update(withPi(stateWithSessions(live)), 0);
    assert.deepEqual([chip('s1'), chip('s2')], [['pi'], ['Claude Code']]);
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
    assert.equal(toneOf(meter), 'ok');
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
      run([{ type: 'connection/changed', value: 'reconnecting' }], stateWithSessions([])),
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
        run([
          {
            type: 'info/loaded',
            info: { ...INFO, remote },
            preferredMode: null,
          },
        ]),
        0,
      );
      assert.equal(hostIcon().hidden, false, name);
      assert.equal(all(hostIcon(), selector).length, 1, name);
      assert.equal(one(sidebar.el, '.sidebar-host').title, title, name);
    }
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
        [
          { type: 'attention/added', ids: ['s4'] },
          { type: 'folded/changed', value: folded },
          ...extra,
        ],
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
      [
        'status-dot dot-awaiting tone-warn',
        'status-dot dot-running tone-running',
        'status-dot dot-unread tone-ok',
      ],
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
      showFolded(folded, [{ type: 'route/changed', value: { view: 'session', id: selected } }]);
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
    sidebar.update(run([{ type: 'theme/changed', value: 'hud' }]), 0);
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
      show([PAST], [{ type: 'theme/changed', value: theme }]);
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
