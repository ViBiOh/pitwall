import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { summary, task } from '../helpers/wire-events.js';
import { settle } from '../../helpers/wait.js';
import { fakeEvent, focused, one } from './dom.js';
import { run, sessionState } from './state.js';
import { calls, header, setupHeader } from './header-harness.js';

/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */

setupHeader();

/**
 * @param {string} name
 * @param {import('../../../src/protocol.js').McpServerView['status']} status
 * @returns {import('../../../src/protocol.js').McpServerView}
 */
const server = (name, status) => ({ name, status, toolCount: 1 });

/**
 * @param {import('../../../src/protocol.js').McpServerView[]} servers
 * @param {import('../../../src/web/js/lib/state.js').Action[]} [extra]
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
        [{ type: 'route/changed', value: { view: 'home' } }],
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
    ['all connected', [[server('a', 'connected')], 'tone-ok']],
    ['one failed', [[server('a', 'connected'), server('b', 'failed')], 'tone-danger']],
    ['one waiting', [[server('a', 'connected'), server('b', 'needs-auth')], 'tone-warn']],
    ['all disabled', [[server('a', 'disabled')], 'tone-none']],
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
    const open = withMcp([server('a', 'connected')], [{ type: 'ui/popover', value: 'mcp' }]);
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
    header.update(withMcp([server('a', 'connected')], [{ type: 'ui/popover', value: 'mcp' }]));
    header.update(sessionState([{ type: 'ui/popover', value: 'mcp' }]));
    assert.equal(one(header.el, '.mcp-panel').hidden, true);
    assert.equal(mcpButton().getAttribute('aria-expanded'), 'false');
  });

  it('gives the focus back to its button only when it was inside the panel', () => {
    const open = withMcp([server('a', 'connected')], [{ type: 'ui/popover', value: 'mcp' }]);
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
    header.update(withMcp([server('a', 'connected')], [{ type: 'ui/popover', value: 'mcp' }]));
    const press = (/** @type {any} */ target) =>
      globalThis.document.dispatchEvent(fakeEvent('pointerdown', { target }));
    press(one(header.el, '.mcp-panel'));
    press(mcpButton());
    assert.deepEqual(calls, []);
    press(globalThis.document.body);
    assert.deepEqual(calls, ['popover null']);
  });

  it('sends the actions of its panel to the session on screen', async () => {
    header.update(withMcp([server('a', 'connected')], [{ type: 'ui/popover', value: 'mcp' }]));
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
        { type: 'ui/popover', value: 'tasks' },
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
