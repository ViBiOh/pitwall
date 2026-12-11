import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { summary, task } from '../helpers/events.js';
import { fakeEvent, focused, installDom, one, pause } from './dom.js';
import { INFO, draftState, run, sessionState } from './state.js';

/** @typedef {import('../../../src/web/js/lib/store.js').AppState} AppState */

installDom();
const { createHeader } = await import('../../../src/web/js/ui/header.js');

/** @type {string[]} */
let calls;
/** @type {ReturnType<typeof createHeader>} */
let header;
/** @type {string|null} */
let renameAnswer;

const select = () => one(header.el, 'select[aria-label="Permission mode"]');
const modelSelect = () => one(header.el, '.model-select');
const effortSelect = () => one(header.el, '.effort-select');
const meter = () => one(header.el, '.context-meter');

/**
 * @param {AppState} state
 * @param {string} mode
 */
function pick(state, mode) {
  header.update(state);
  select().value = mode;
  select().dispatchEvent(fakeEvent('change'));
}

beforeEach(() => {
  installDom();
  mock.timers.enable({ apis: ['setInterval'] });
  calls = [];
  renameAnswer = null;
  header = createHeader({
    onMenu: () => {},
    onMode: async (sessionId, mode) => {
      calls.push(`session ${sessionId} ${mode}`);
      return { permissionMode: mode };
    },
    onDraftMode: (mode) => calls.push(`next ${mode}`),
    onModel: async (sessionId, model) => {
      calls.push(`model ${sessionId} ${model}`);
      return { model };
    },
    onEffort: async (sessionId, effort) => {
      calls.push(`effort ${sessionId} ${effort}`);
      return { effort };
    },
    onDraftModel: (model) => calls.push(`draft model ${model}`),
    onDraftEffort: (effort) => calls.push(`draft effort ${effort}`),
    onResume: () => {},
    onClose: () => {},
    onBell: () => {},
    onPopover: (popover) => calls.push(`popover ${popover}`),
    onRenameStart: (sessionId) => calls.push(`rename start ${sessionId}`),
    onRename: async (sessionId, title) => {
      calls.push(`rename ${sessionId} ${title}`);
      return renameAnswer;
    },
    onRenameEnd: () => calls.push('rename end'),
    onActivity: () => {},
    onCompact: (sessionId) => calls.push(`compact ${sessionId}`),
    onStopTask: async (sessionId, taskId) => {
      calls.push(`stop ${sessionId} ${taskId}`);
      return true;
    },
    mcp: {
      reconnectMcp: async (sessionId, name) => {
        calls.push(`reconnect ${sessionId} ${name}`);
        return { ok: true, result: { servers: [] } };
      },
      setMcpEnabled: async (sessionId, name, enabled) => {
        calls.push(`enable ${sessionId} ${name} ${enabled}`);
        return { ok: true, result: { servers: [] } };
      },
      startMcpAuth: async () => ({ ok: true, result: { status: 'authorized', servers: [] } }),
      finishMcpAuth: async () => ({ ok: true, result: { servers: [] } }),
    },
  });
});

afterEach(() => mock.timers.reset());

describe('mode selector', () => {
  it('changes the open live session and nothing else', () => {
    pick(sessionState(), 'acceptEdits');
    assert.deepEqual(calls, ['session s1 acceptEdits']);
  });

  it('shows the mode of the live session, not the one new sessions start in', () => {
    const state = run(
      [{ type: 'stream/sessions', sessions: [summary({ permissionMode: 'default' })] }],
      run([{ type: 'info/loaded', info: INFO, preferredMode: 'plan' }], sessionState()),
    );
    header.update(state);
    assert.equal(select().value, 'default');
  });

  it('sets the mode of the next session from the new session draft', () => {
    pick(draftState(), 'plan');
    assert.deepEqual(calls, ['next plan']);
  });

  it('sets the mode of the next session from a session that is no longer live', () => {
    const history = run([
      { type: 'info/loaded', info: INFO, preferredMode: null },
      { type: 'route/changed', route: { view: 'session', id: 's9' } },
    ]);
    pick(history, 'plan');
    assert.deepEqual(calls, ['next plan']);
  });

  it('is hidden on the home view and for a failed session', () => {
    header.update(run([{ type: 'info/loaded', info: INFO, preferredMode: null }]));
    assert.equal(select().hidden, true);
    header.update(
      run([{ type: 'stream/sessions', sessions: [summary({ status: 'failed' })] }], sessionState()),
    );
    assert.equal(select().hidden, true);
  });

  /** @type {Record<string, [string|null, string]>} */
  const starting = {
    'starts a new session in the remembered mode': ['plan', 'plan'],
    'falls back to the server default for a mode the server does not offer': [
      'bypassPermissions',
      'auto',
    ],
    'falls back to the server default when nothing was picked': [null, 'auto'],
  };
  for (const [name, [preferred, want]] of Object.entries(starting)) {
    it(name, () => {
      header.update(
        run([{ type: 'info/loaded', info: INFO, preferredMode: preferred }], draftState()),
      );
      assert.equal(select().value, want);
    });
  }

  it('offers every mode the server allows, each with a hint', () => {
    header.update(draftState());
    const options = select().querySelectorAll('option');
    assert.deepEqual(
      options.map((/** @type {any} */ option) => option.value),
      INFO.permissionModes,
    );
    assert.ok(options.every((/** @type {any} */ option) => option.title !== ''));
  });
});

/** @type {import('../../../src/protocol.js').ModelOption[]} */
const MODELS = [
  {
    value: 'default',
    resolved: 'claude-opus-5-5',
    name: 'Default',
    description: '',
    efforts: ['low', 'high', 'max'],
  },
  { value: 'sonnet', resolved: 'claude-sonnet-5-5', name: 'Sonnet', description: '', efforts: [] },
];

/**
 * @param {Partial<import('../../../src/protocol.js').SessionSummary>} fields
 * @param {import('../../../src/protocol.js').ModelOption[]} [models]
 */
const withSession = (fields, models = MODELS) =>
  run(
    [
      { type: 'stream/sessions', sessions: [summary(fields)] },
      { type: 'stream/models', sessionId: 's1', models },
    ],
    sessionState(),
  );

describe('model selector', () => {
  it('switches the model of the open live session', () => {
    header.update(withSession({ model: 'claude-opus-5-5' }));
    assert.deepEqual([modelSelect().hidden, modelSelect().value], [false, 'default']);
    modelSelect().value = 'sonnet';
    modelSelect().dispatchEvent(fakeEvent('change'));
    assert.deepEqual(calls, ['model s1 sonnet']);
  });

  /** @type {Record<string, AppState>} */
  const hidden = {
    'before Claude Code lists the models': withSession({ model: 'claude-opus-5-5' }, []),
    'before Claude Code reports the model': withSession({ model: null }),
    'for a failed session': withSession({ model: 'claude-opus-5-5', status: 'failed' }),
    'on the new session draft': run(
      [{ type: 'route/changed', route: { view: 'draft' } }],
      withSession({ model: 'claude-opus-5-5' }),
    ),
  };
  for (const [name, state] of Object.entries(hidden)) {
    it(`is hidden ${name}`, () => {
      header.update(state);
      assert.equal(modelSelect().hidden, true);
    });
  }
});

describe('select icons', () => {
  it('puts the icon a theme may replace in front of each select, the select after it', () => {
    header.update(withSession({ model: 'claude-opus-5-5', effort: 'high' }));
    for (const [name, select] of /** @type {const} */ ([
      ['model', modelSelect()],
      ['effort', effortSelect()],
      ['mode', one(header.el, '[aria-label="Permission mode"]')],
    ])) {
      const box = /** @type {any} */ (select).parentNode;
      assert.equal(box.className, 'choice', name);
      const [iconNode, last] = box.childNodes;
      assert.equal(iconNode.className, `choice-icon choice-icon-${name}`, name);
      assert.equal(iconNode.getAttribute('aria-hidden'), 'true', name);
      assert.equal(last, select, name);
    }
  });
});

describe('selectors of a new session', () => {
  /** @param {import('../../../src/protocol.js').ModelOption[]} models */
  const draft = (models) =>
    run(
      [
        { type: 'route/changed', route: { view: 'draft' } },
        { type: 'draftModels/loaded', models },
      ],
      draftState(),
    );

  it('picks the model and effort the new session starts on, from the defaults', () => {
    header.update(draft(MODELS));
    assert.deepEqual(
      [modelSelect().hidden, modelSelect().value, effortSelect().hidden, effortSelect().value],
      [false, 'default', false, 'high'],
      'xhigh lowered to the highest level the model takes',
    );
    effortSelect().value = 'max';
    effortSelect().dispatchEvent(fakeEvent('change'));
    modelSelect().value = 'sonnet';
    modelSelect().dispatchEvent(fakeEvent('change'));
    assert.deepEqual(calls, ['draft effort max', 'draft model sonnet']);
  });

  it('are hidden before any session has listed the models', () => {
    header.update(draft([]));
    assert.deepEqual([modelSelect().hidden, effortSelect().hidden], [true, true]);
  });
});

describe('effort selector', () => {
  it('sets the effort of the open live session among the levels of its model', () => {
    header.update(withSession({ model: 'claude-opus-5-5', effort: 'high' }));
    assert.deepEqual(
      [
        effortSelect().hidden,
        effortSelect().value,
        effortSelect()
          .querySelectorAll('option')
          .map((/** @type {any} */ option) => option.value),
      ],
      [false, 'high', ['low', 'high', 'max']],
    );
    effortSelect().value = 'max';
    effortSelect().dispatchEvent(fakeEvent('change'));
    assert.deepEqual(calls, ['effort s1 max']);
  });

  /** @type {Record<string, AppState>} */
  const hidden = {
    'for a model without levels': withSession({ model: 'sonnet' }),
    'before Claude Code lists the models': withSession({ model: 'claude-opus-5-5' }, []),
    'before Claude Code reports the model': withSession({ model: null }),
    'for a failed session': withSession({ model: 'claude-opus-5-5', status: 'failed' }),
  };
  for (const [name, state] of Object.entries(hidden)) {
    it(`is hidden ${name}`, () => {
      header.update(state);
      assert.equal(effortSelect().hidden, true);
    });
  }
});

describe('context meter', () => {
  /** @type {Record<string, {percentage: number, value: number, level: string}>} */
  const levels = {
    'a light session': { percentage: 12, value: 12, level: 'ok' },
    'a session nearing compaction': { percentage: 75, value: 75, level: 'warn' },
    'a nearly full session': { percentage: 92, value: 92, level: 'danger' },
    'a session over its window': { percentage: 104, value: 100, level: 'danger' },
  };
  for (const [name, { percentage, value, level }] of Object.entries(levels)) {
    it(`shows ${name} with the numbers on hover`, () => {
      header.update(
        withSession({
          context: { percentage, totalTokens: 1_000, maxTokens: 200_000, autoCompact: true },
        }),
      );
      const label = `${percentage}% of the context used (1K of 200K tokens)`;
      assert.deepEqual(
        [meter().hidden, Number(meter().value), meter().dataset.level, meter().title],
        [false, value, level, label],
      );
      assert.equal(meter().getAttribute('aria-label'), label);
    });
  }

  it('is hidden before the first measure and for a failed session', () => {
    header.update(withSession({ context: null }));
    assert.equal(meter().hidden, true);
    header.update(
      withSession({
        status: 'failed',
        context: { percentage: 5, totalTokens: 1, maxTokens: 10, autoCompact: true },
      }),
    );
    assert.equal(meter().hidden, true);
  });
});

/**
 * @param {string} name
 * @param {import('../../../src/protocol.js').McpServerView['status']} status
 * @returns {import('../../../src/protocol.js').McpServerView}
 */
const server = (name, status) => ({ name, status, toolCount: 1 });

/**
 * @param {import('../../../src/protocol.js').McpServerView[]} servers
 * @param {import('../../../src/web/js/lib/store.js').Action[]} [extra]
 */
const withMcp = (servers, extra = []) =>
  run([{ type: 'stream/mcp', sessionId: 's1', servers }, ...extra], sessionState());

const mcpButton = () => one(header.el, '.pill-mcp');
const mcpDot = () => one(mcpButton(), '.mcp-dot');

describe('mcp button', () => {
  it('is hidden when the session has no servers and on other views', () => {
    header.update(sessionState());
    assert.equal(mcpButton().hidden, true);
    header.update(
      run(
        [{ type: 'route/changed', route: { view: 'home' } }],
        withMcp([server('db', 'connected')]),
      ),
    );
    assert.equal(mcpButton().hidden, true);
  });

  it('is hidden for a session that failed', () => {
    header.update(
      run(
        [{ type: 'stream/sessions', sessions: [summary({ status: 'failed' })] }],
        withMcp([server('db', 'connected')]),
      ),
    );
    assert.equal(mcpButton().hidden, true);
  });

  const tones = new Map([
    ['all connected', [[server('a', 'connected')], 'mcp-ok']],
    ['one failed', [[server('a', 'connected'), server('b', 'failed')], 'mcp-bad']],
    ['one waiting', [[server('a', 'connected'), server('b', 'needs-auth')], 'mcp-warn']],
    ['all disabled', [[server('a', 'disabled')], 'mcp-none']],
  ]);
  for (const [name, [servers, tone]] of tones) {
    it(`shows a ${tone} dot when ${name}`, () => {
      header.update(withMcp(/** @type {any} */ (servers)));
      assert.equal(mcpButton().hidden, false);
      assert.ok(mcpDot().classList.contains(/** @type {string} */ (tone)));
    });
  }

  it('names its state in text, so the dot colour is never the only signal', () => {
    header.update(withMcp([server('a', 'connected'), server('b', 'failed')]));
    assert.equal(mcpDot().getAttribute('aria-hidden'), 'true');
    assert.match(mcpButton().textContent, /MCP.*1 of 2 MCP servers failed/);
    assert.equal(mcpButton().getAttribute('aria-haspopup'), 'dialog');
  });

  it('asks to open and to close, and reflects the state it is given', () => {
    const open = withMcp([server('a', 'connected')], [{ type: 'ui/popover', popover: 'mcp' }]);
    header.update(withMcp([server('a', 'connected')]));
    mcpButton().click();
    assert.deepEqual(calls, ['popover mcp']);
    header.update(open);
    assert.equal(mcpButton().getAttribute('aria-expanded'), 'true');
    assert.equal(one(header.el, '.mcp-panel').hidden, false);
    mcpButton().click();
    assert.deepEqual(calls, ['popover mcp', 'popover null']);
  });

  it('keeps the panel closed when the session loses its servers', () => {
    header.update(withMcp([server('a', 'connected')], [{ type: 'ui/popover', popover: 'mcp' }]));
    header.update(sessionState([{ type: 'ui/popover', popover: 'mcp' }]));
    assert.equal(one(header.el, '.mcp-panel').hidden, true);
    assert.equal(mcpButton().getAttribute('aria-expanded'), 'false');
  });

  it('gives the focus back to its button only when it was inside the panel', () => {
    const open = withMcp([server('a', 'connected')], [{ type: 'ui/popover', popover: 'mcp' }]);
    const closed = withMcp([server('a', 'connected')]);
    header.update(open);
    assert.equal(focused(), one(header.el, '.mcp-panel'));
    header.update(closed);
    assert.equal(focused(), mcpButton());
    header.update(open);
    const elsewhere = one(header.el, '.menu-button');
    elsewhere.focus();
    header.update(closed);
    assert.equal(focused(), elsewhere);
  });

  it('closes on a press outside the panel, but not on its button or inside it', () => {
    header.update(withMcp([server('a', 'connected')], [{ type: 'ui/popover', popover: 'mcp' }]));
    const press = (/** @type {any} */ target) =>
      globalThis.document.dispatchEvent(fakeEvent('pointerdown', { target }));
    press(one(header.el, '.mcp-panel'));
    press(mcpButton());
    assert.deepEqual(calls, []);
    press(globalThis.document.body);
    assert.deepEqual(calls, ['popover null']);
  });

  it('sends the actions of its panel to the session on screen', async () => {
    header.update(withMcp([server('a', 'connected')], [{ type: 'ui/popover', popover: 'mcp' }]));
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    one(header.el, '[data-action="reconnect"]').click();
    await settle();
    one(header.el, '[data-action="enable"]').click();
    await settle();
    assert.deepEqual(calls, ['reconnect s1 a', 'enable s1 a false']);
  });
});

describe('background tasks pill', () => {
  it('asks to open and closes on a press outside', () => {
    const state = run(
      [
        { type: 'stream/sessions', sessions: [summary({ backgroundTasks: 1 })] },
        { type: 'stream/tasks', sessionId: 's1', tasks: [task()] },
        { type: 'ui/popover', popover: 'tasks' },
      ],
      sessionState(),
    );
    header.update(state);
    globalThis.document.dispatchEvent(
      fakeEvent('pointerdown', { target: globalThis.document.body }),
    );
    assert.deepEqual(calls, ['popover null']);
  });
});

describe('queued pill', () => {
  const queuedPill = () => one(header.el, '.pill-queued');

  const cases = {
    'nothing waits': { queued: 0, hidden: true },
    'two messages wait': { queued: 2, hidden: false },
  };
  for (const [name, { queued, hidden }] of Object.entries(cases)) {
    it(`is ${hidden ? 'hidden' : 'shown'} when ${name}`, () => {
      header.update(
        run(
          [{ type: 'stream/sessions', sessions: [summary({ status: 'running', queued })] }],
          sessionState(),
        ),
      );
      assert.equal(queuedPill().hidden, hidden);
      assert.equal(queuedPill().textContent, `${queued} queued`);
    });
  }
});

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
    header.update(run([{ type: 'route/changed', route: { view: 'home' } }], sessionState()));
    assert.equal(pencil().hidden, true);
    header.update(run([{ type: 'route/changed', route: { view: 'session', id: 'gone' } }]));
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
    renameAnswer = 'Title too long';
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
  const warning = () => one(header.el, '.topbar-branch-warning');

  /** @type {Record<string, {fields: Partial<import('../../../src/protocol.js').SessionSummary>, shown: string | null, warned: string | null}>} */
  const cases = {
    'no repository': { fields: {}, shown: null, warned: null },
    'a new session': { fields: { gitBranch: 'main' }, shown: 'main', warned: null },
    'resumed on the same branch': {
      fields: { gitBranch: 'main', resumedFromBranch: 'main' },
      shown: 'main',
      warned: null,
    },
    'resumed on another branch': {
      fields: { gitBranch: 'main', resumedFromBranch: 'feat/x' },
      shown: 'main',
      warned: 'was on feat/x',
    },
    'resumed before the first read': {
      fields: { resumedFromBranch: 'feat/x' },
      shown: null,
      warned: null,
    },
    'a failed session': {
      fields: { gitBranch: 'main', resumedFromBranch: 'feat/x', status: 'failed' },
      shown: null,
      warned: null,
    },
  };
  for (const [name, { fields, shown, warned }] of Object.entries(cases)) {
    it(`shows ${name}`, () => {
      header.update(
        run([{ type: 'stream/sessions', sessions: [summary(fields)] }], sessionState()),
      );
      assert.deepEqual(
        [
          branch().hidden ? null : branch().textContent,
          warning().hidden ? null : warning().textContent,
        ],
        [shown, warned],
      );
    });
  }

  it('names both branches in the warning tooltip', () => {
    header.update(
      run(
        [
          {
            type: 'stream/sessions',
            sessions: [summary({ gitBranch: 'main', resumedFromBranch: 'feat/x' })],
          },
        ],
        sessionState(),
      ),
    );
    assert.equal(warning().title, 'This session last ran on feat/x, the folder is now on main');
  });
});
describe('open in Claude Code', () => {
  const SESSION_ID = '0b7e1c2a-4d5e-4f60-8a71-92b3c4d5e6f7';
  const FORK = '11111111-2222-4333-8444-555555555555';
  const button = () => one(header.el, 'button[aria-label="Open in Claude Code"]');
  const popover = () => one(header.el, '.terminal-popover');
  /** @type {string[]} */
  let copied;
  const settle = () => new Promise((resolve) => setImmediate(resolve));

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
        { type: 'route/changed', route: { view: 'session', id: SESSION_ID } },
        { type: 'ui/popover', popover: open ? 'terminal' : null },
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
    header.update(run([{ type: 'ui/popover', popover: 'terminal' }], draftState()));
    assert.deepEqual([button().hidden, popover().hidden], [true, true]);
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
        { type: 'ui/popover', popover: open ? 'compact' : null },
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
          { type: 'info/loaded', info: INFO, preferredMode: null },
          { type: 'route/changed', route: { view: 'home' } },
          { type: 'theme/changed', theme },
        ]),
      );
      assert.equal(one(header.el, '.topbar-title').textContent, heading);
    });
  }

  it('has no theme picker', () => {
    assert.equal(header.el.querySelector('select[name="theme"]'), null);
  });
});
