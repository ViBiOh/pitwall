import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { summary } from '../helpers/wire-events.js';
import { settle } from '../../helpers/wait.js';
import { fakeEvent, focused, one, pause } from './dom.js';
import { INFO, TWO_HARNESSES, run, sessionState, unstartedState } from './state.js';
import { answerRename, calls, header, setupHeader } from './header-harness.js';

/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */

setupHeader();

describe('rename', () => {
  const pencil = () => one(header.el, '.rename-button');
  const input = () => one(header.el, '.title-input');
  const form = () => one(header.el, '.title-form');
  const error = () => one(header.el, '.title-error');
  /** @param {string|null} renameId */
  const editing = (renameId = 's1') =>
    run([{ type: 'ui/rename', sessionId: renameId }], sessionState());

  it('offers a rename for a session it knows the title of, and nowhere else', () => {
    header.update(sessionState());
    assert.equal(pencil().hidden, false);
    header.update(run([{ type: 'route/changed', value: { view: 'home' } }], sessionState()));
    assert.equal(pencil().hidden, true);
    header.update(run([{ type: 'route/changed', value: { view: 'session', id: 'gone' } }]));
    assert.equal(pencil().hidden, true);
    header.update(sessionState());
    pencil().click();
    assert.deepEqual(calls, ['rename start s1']);
  });

  it('edits the raw title in place, focused and bounded by the server limit', () => {
    header.update(editing());
    assert.equal(form().hidden, false);
    assert.equal(one(header.el, '.topbar-title').hidden, true);
    assert.equal(pencil().hidden, true);
    assert.equal(input().value, 'Fix the bug');
    assert.equal(input().maxLength, 80);
    assert.equal(focused(), input());
  });

  it('saves the trimmed title on Enter, and leaves the editor once the store says so', async () => {
    header.update(editing());
    input().value = '  Better name  ';
    form().dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.deepEqual(calls, ['rename s1 Better name']);
    header.update(editing(null));
    assert.equal(form().hidden, true);
    assert.equal(one(header.el, '.topbar-title').hidden, false);
    assert.equal(focused(), pencil());
  });

  it('shows the complaint of the server and keeps editing', async () => {
    answerRename('Title too long');
    header.update(editing());
    input().value = 'Other';
    form().dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.equal(error().hidden, false);
    assert.equal(error().textContent, 'Title too long');
    assert.equal(form().hidden, false);
  });

  it('saves nothing for a blank or an unchanged title', async () => {
    header.update(editing());
    input().value = '   ';
    form().dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.equal(error().textContent, 'The title cannot be blank.');
    input().value = 'Fix the bug';
    form().dispatchEvent(fakeEvent('submit'));
    await pause();
    assert.deepEqual(calls, ['rename end']);
  });

  it('cancels on Escape without letting the key reach the page, and on blur', () => {
    header.update(editing());
    let stopped = false;
    input().dispatchEvent(
      fakeEvent('keydown', {
        key: 'Escape',
        stopPropagation: () => {
          stopped = true;
        },
      }),
    );
    assert.equal(stopped, true);
    input().dispatchEvent(fakeEvent('blur'));
    assert.deepEqual(calls, ['rename end', 'rename end']);
  });

  it('keeps the typed title when the window loses focus', () => {
    header.update(editing());
    const doc = /** @type {any} */ (document);
    doc.windowFocused = false;
    input().dispatchEvent(fakeEvent('blur'));
    doc.windowFocused = true;
    assert.deepEqual(calls, []);
  });

  it('leaves Escape to the input method while composing', () => {
    header.update(editing());
    let stopped = false;
    input().dispatchEvent(
      fakeEvent('keydown', {
        key: 'Escape',
        isComposing: true,
        stopPropagation: () => {
          stopped = true;
        },
      }),
    );
    assert.deepEqual([calls, stopped], [[], false]);
  });
});

describe('branch', () => {
  const branch = () => one(header.el, '.topbar-branch');

  /** @type {Record<string, {fields: Partial<import('../../../src/protocol.js').SessionSummary>, shown: string | null}>} */
  const cases = {
    'no repository': { fields: {}, shown: null },
    'a branch': { fields: { gitBranch: 'main' }, shown: 'main' },
    'a failed session': { fields: { gitBranch: 'main', status: 'failed' }, shown: null },
  };
  for (const [name, { fields, shown }] of Object.entries(cases)) {
    it(`shows ${name}`, () => {
      header.update(
        run([{ type: 'stream/sessions', sessions: [summary(fields)] }], sessionState()),
      );
      assert.equal(branch().hidden ? null : branch().textContent, shown);
    });
  }

  it('follows the branch when it changes, and hides it when it goes', () => {
    const shown = [];
    for (const gitBranch of ['main', 'feat/x', null]) {
      header.update(
        run([{ type: 'stream/sessions', sessions: [summary({ gitBranch })] }], sessionState()),
      );
      shown.push(branch().hidden ? null : [branch().textContent, branch().title]);
    }
    assert.deepEqual(shown, [['main', 'main'], ['feat/x', 'feat/x'], null]);
  });
});
describe('open in Claude Code', () => {
  const SESSION_ID = '0b7e1c2a-4d5e-4f60-8a71-92b3c4d5e6f7';
  const FORK = '11111111-2222-4333-8444-555555555555';
  const button = () => one(header.el, 'button[aria-label="Open in Claude Code"]');
  const popover = () => one(header.el, '.terminal-popover');
  /** @type {string[]} */
  let copied;
  beforeEach(() => {
    copied = [];
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async (/** @type {string} */ text) => copied.push(text) } },
    });
  });

  /**
   * @param {Partial<import('../../../src/protocol.js').SessionSummary>} fields
   * @param {boolean} open
   */
  const openSession = (fields, open) =>
    run(
      [
        {
          type: 'stream/sessions',
          sessions: [summary({ id: SESSION_ID, cwd: "/work/it's", ...fields })],
        },
        { type: 'route/changed', value: { view: 'session', id: SESSION_ID } },
        { type: 'ui/popover', value: open ? 'terminal' : null },
      ],
      sessionState(),
    );

  it('opens the popover instead of copying', () => {
    header.update(openSession({}, false));
    assert.deepEqual([button().hidden, popover().hidden], [false, true]);
    button().dispatchEvent(fakeEvent('click'));
    assert.deepEqual([calls, copied], [['popover terminal'], []]);
  });

  /** @type {Record<string, {fields: Partial<import('../../../src/protocol.js').SessionSummary>, command: string, note: RegExp}>} */
  const cases = {
    'a live session': {
      fields: {},
      command: `cd '/work/it'\\''s' && claude --resume ${SESSION_ID}`,
      note: /Close the session here first/,
    },
    'a session Claude Code forked': {
      fields: { sdkSessionId: FORK },
      command: `cd '/work/it'\\''s' && claude --resume ${FORK}`,
      note: /Close the session here first/,
    },
    'a failed session': {
      fields: { status: 'failed' },
      command: `cd '/work/it'\\''s' && claude --resume ${SESSION_ID}`,
      note: /where the transcript of the session is kept/,
    },
  };
  for (const [name, { fields, command, note }] of Object.entries(cases)) {
    it(`shows and copies the command for ${name}`, async () => {
      header.update(openSession(fields, true));
      assert.equal(popover().hidden, false);
      assert.equal(button().getAttribute('aria-expanded'), 'true');
      assert.equal(one(popover(), 'code').textContent, command);
      assert.match(one(popover(), '.popover-note').textContent, note);
      one(popover(), 'button').dispatchEvent(fakeEvent('click'));
      await settle();
      assert.deepEqual(copied, [command]);
    });
  }

  it('is hidden, popover included, without a session to open', () => {
    header.update(run([{ type: 'ui/popover', value: 'terminal' }], unstartedState()));
    assert.deepEqual([button().hidden, popover().hidden], [true, true]);
  });

  it('names the agent of the session and opens it with its own command', () => {
    header.update(
      run([{ type: 'info/refreshed', info: TWO_HARNESSES }], openSession({ harness: 'pi' }, true)),
    );
    const piButton = one(header.el, 'button[aria-label="Open in pi"]');
    assert.equal(piButton.hidden, false);
    assert.equal(one(popover(), '.popover-title').textContent, 'Open in pi');
    assert.equal(
      one(popover(), 'code').textContent,
      `cd '/work/it'\\''s' && pi --session ${SESSION_ID}`,
    );
  });
});

describe('compact', () => {
  const button = () => one(header.el, '.compact-button');
  const popover = () => one(header.el, '.compact-popover');

  /**
   * @param {Partial<import('../../../src/protocol.js').ContextUsage>} context
   * @param {Partial<import('../../../src/protocol.js').SessionSummary>} [fields]
   * @param {boolean} [open]
   */
  const withContext = (context, fields = {}, open = false) =>
    run(
      [
        {
          type: 'stream/sessions',
          sessions: [
            summary({
              context: {
                percentage: 72,
                totalTokens: 144_000,
                maxTokens: 200_000,
                autoCompact: false,
                ...context,
              },
              ...fields,
            }),
          ],
        },
        { type: 'ui/popover', value: open ? 'compact' : null },
      ],
      sessionState(),
    );

  /** @type {Record<string, {state: AppState, shown: boolean}>} */
  const cases = {
    'autocompact off at the warning level': { state: withContext({}), shown: true },
    'autocompact off in the red': { state: withContext({ percentage: 95 }), shown: true },
    'autocompact off below the warning level': {
      state: withContext({ percentage: 69 }),
      shown: false,
    },
    'autocompact on': { state: withContext({ autoCompact: true }), shown: false },
    'a failed session': { state: withContext({}, { status: 'failed' }), shown: false },
    'a harness without the compact command': {
      state: run(
        [{ type: 'info/refreshed', info: TWO_HARNESSES }],
        withContext({}, { harness: 'pi' }),
      ),
      shown: false,
    },
  };
  for (const [name, { state, shown }] of Object.entries(cases)) {
    it(`${shown ? 'offers' : 'does not offer'} to compact with ${name}`, () => {
      header.update(state);
      assert.equal(button().hidden, !shown);
    });
  }

  it('waits for the turn to end', () => {
    header.update(withContext({}, { status: 'running' }));
    assert.deepEqual([button().hidden, button().disabled], [false, true]);
    header.update(withContext({}, { status: 'idle' }));
    assert.equal(button().disabled, false);
  });

  it('asks before compacting, then compacts the open session', () => {
    header.update(withContext({}));
    button().dispatchEvent(fakeEvent('click'));
    assert.deepEqual(calls, ['popover compact']);
    header.update(withContext({}, {}, true));
    assert.equal(popover().hidden, false);
    assert.match(popover().textContent, /72% of the context used/);
    one(popover(), 'button').dispatchEvent(fakeEvent('click'));
    assert.deepEqual(calls, ['popover compact', 'compact s1']);
  });

  it('keeps the popover closed once there is nothing to offer', () => {
    header.update(withContext({ autoCompact: true }, {}, true));
    assert.equal(popover().hidden, true);
  });
});

describe('theme', () => {
  const cases = [
    { theme: 'default', heading: 'pitwall' },
    { theme: 'hud', heading: 'JARVIS' },
    { theme: 'snow', heading: 'pitwall' },
    { theme: 'gone', heading: 'pitwall' },
  ];
  for (const { theme, heading } of cases) {
    it(`names the home view ${heading} with the ${theme} theme`, () => {
      header.update(
        run([
          { type: 'info/loaded', info: INFO, preferredMode: null, preferredHarness: null },
          { type: 'route/changed', value: { view: 'home' } },
          { type: 'theme/changed', value: theme },
        ]),
      );
      assert.equal(one(header.el, '.topbar-title').textContent, heading);
    });
  }

  it('has no theme picker', () => {
    assert.equal(header.el.querySelector('select[name="theme"]'), null);
  });
});
