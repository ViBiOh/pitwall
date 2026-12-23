import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { all, fakeEvent, focused, installDom, one } from './dom.js';
import { settle } from '../../helpers/wait.js';

installDom();
const { createMcpPanel } = await import('../../../src/web/js/ui/mcp-panel.js');
const { EXPIRED } = await import('../../../src/web/js/lib/mcp-flow.js');

/** @typedef {import('../../../src/protocol.js').McpServerView} McpServerView */

/**
 * @param {string} name
 * @param {McpServerView['status']} status
 * @param {Partial<McpServerView>} [extra]
 * @returns {McpServerView}
 */
const server = (name, status, extra = {}) => ({ name, status, toolCount: 2, ...extra });

/** @type {string[]} */
let calls;
/** @type {any} */
let reconnectResult;
/** @type {any} */
let enableResult;
/** @type {any} */
let signInResult;
/** @type {any} */
let finishResult;
/** @type {any} */
let signOutResult;
/** @type {(() => void)|null} */
let holdSignOut;
/** @type {(() => void)|null} */
let holdReconnect;
/** @type {ReturnType<typeof createMcpPanel>} */
let panel;

const ANSWERED = { ok: true, result: { servers: [] } };

/**
 * @param {McpServerView[]} servers
 * @param {{open?: boolean, session?: string, toggle?: boolean, agent?: string, command?: string|null}} [options]
 */
const show = (
  servers,
  { open = true, session = 's1', toggle = true, agent = 'Claude Code', command = 'claude' } = {},
) =>
  panel.update({
    open,
    sessionId: session,
    servers,
    label: 'summary line',
    toggle,
    agent,
    command,
  });
/** @param {string} name */
const row = (name) => one(panel.el, `[data-server="${name}"]`);
/**
 * @param {string} name
 * @param {string} action
 */
const button = (name, action) => one(row(name), `[data-action="${action}"]`);

beforeEach(() => {
  installDom();
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  calls = [];
  reconnectResult = ANSWERED;
  enableResult = ANSWERED;
  signInResult = {
    ok: true,
    result: {
      status: 'pending',
      authUrl: 'https://auth.example/authorize?x=1',
      paste: true,
      openedOnHost: false,
      expiresAt: Date.now() + 60_000,
      servers: [],
    },
  };
  finishResult = ANSWERED;
  signOutResult = ANSWERED;
  holdReconnect = null;
  holdSignOut = null;
  panel = createMcpPanel({
    now: () => Date.now(),
    onReconnect: async (name) => {
      calls.push(`reconnect ${name}`);
      if (holdReconnect !== null) {
        await new Promise((resolve) => {
          holdReconnect = /** @type {() => void} */ (resolve);
        });
      }
      return reconnectResult;
    },
    onEnable: async (name, enabled) => {
      calls.push(`enable ${name} ${enabled}`);
      return enableResult;
    },
    onSignIn: async (name) => {
      calls.push(`signin ${name}`);
      return signInResult;
    },
    onFinish: async (name, address) => {
      calls.push(`finish ${name} ${address}`);
      return finishResult;
    },
    onSignOut: async (name) => {
      calls.push(`signout ${name}`);
      if (holdSignOut !== null) {
        await new Promise((resolve) => {
          holdSignOut = /** @type {() => void} */ (resolve);
        });
      }
      return signOutResult;
    },
  });
});

afterEach(() => {
  show([], { open: false });
  mock.timers.reset();
});

describe('terminal sign in steps', () => {
  /** @type {Record<string, [string, string|null, string]>} */
  const cases = {
    'a program to run': ['pi', 'pi', 'Run pi in a terminal on the host.'],
    'an unknown program': ['pi', null, 'Open pi in a terminal on the host.'],
  };
  for (const [name, [agent, command, first]] of Object.entries(cases)) {
    it(`names the agent when there is ${name}`, () => {
      show([server('docs', 'needs-auth')], { agent, command });
      assert.ok(one(panel.el, '.mcp-steps').textContent.includes(first));
    });
  }
});

describe('mcp panel rendering', () => {
  it('stays hidden and draws nothing while closed', () => {
    show([server('db', 'connected')], { open: false });
    assert.equal(panel.el.hidden, true);
    assert.equal(all(panel.el, '.mcp-server').length, 0);
  });

  it('is a labelled dialog that takes focus when it opens, once', () => {
    show([server('db', 'connected')]);
    assert.equal(panel.el.getAttribute('role'), 'dialog');
    assert.equal(panel.el.getAttribute('aria-label'), 'MCP servers');
    assert.equal(focused(), panel.el);
    const outside = globalThis.document.body;
    outside.focus();
    show([server('db', 'connected')]);
    assert.equal(focused(), outside);
  });

  it('shows the summary line and each server with status, source and tool count', () => {
    show([
      server('db', 'connected', { source: 'project', toolCount: 1 }),
      server('web', 'failed', { error: 'connection refused' }),
    ]);
    assert.equal(one(panel.el, '.mcp-summary').textContent, 'summary line');
    assert.match(row('db').textContent, /db/);
    assert.match(row('db').textContent, /Connected/);
    assert.match(row('db').textContent, /project · 1 tool(?!s)/);
    assert.match(row('web').textContent, /Failed/);
    assert.match(row('web').textContent, /2 tools/);
    assert.match(one(row('web'), '.error-text').textContent, /connection refused/);
  });

  it('hides the status dot from assistive technology and names the status in text', () => {
    show([server('db', 'connected')]);
    assert.equal(one(row('db'), '.mcp-dot').getAttribute('aria-hidden'), 'true');
    assert.match(one(row('db'), '.mcp-badge').textContent, /Connected/);
  });

  it('spells out hidden characters in every untrusted string', () => {
    show([server('d‮b', 'failed', { source: 'p‍q', error: 'bad‮ness' })], {});
    const text = panel.el.textContent;
    assert.match(text, /d⟨U\+202E⟩b/);
    assert.match(text, /p⟨U\+200D⟩q/);
    assert.match(text, /bad⟨U\+202E⟩ness/);
  });

  it('offers Disable for a live server and Enable for a disabled one, which cannot reconnect', () => {
    show([server('db', 'connected'), server('off', 'disabled')]);
    assert.equal(button('db', 'enable').textContent, 'Disable');
    assert.equal(button('off', 'enable').textContent, 'Enable');
    assert.equal(row('off').querySelector('[data-action="reconnect"]'), null);
  });

  it('offers neither Enable nor Disable when the agent cannot toggle its servers', () => {
    show([server('db', 'connected'), server('off', 'disabled')], { toggle: false });
    assert.equal(panel.el.querySelector('[data-action="enable"]'), null);
    assert.ok(button('db', 'reconnect'));
  });

  it('keeps rows of servers that did not change', () => {
    show([server('a', 'connected'), server('b', 'connected')]);
    const [first, second] = all(panel.el, '.mcp-server');
    show([server('a', 'connected'), server('b', 'failed', { error: 'x' })]);
    assert.equal(all(panel.el, '.mcp-server')[0], first);
    assert.notEqual(all(panel.el, '.mcp-server')[1], second);
  });

  it('starts over for another session, even with the same server names', () => {
    show([server('db', 'connected')]);
    const before = row('db');
    show([server('db', 'connected')], { session: 's2' });
    assert.notEqual(row('db'), before);
    assert.equal(all(panel.el, '.mcp-server').length, 1);
  });
});

describe('mcp panel actions', () => {
  it('reconnects, disables the buttons and spins until the answer arrives', async () => {
    holdReconnect = () => {};
    show([server('db', 'failed', { error: 'x' })]);
    button('db', 'reconnect').click();
    await settle();
    assert.deepEqual(calls, ['reconnect db']);
    assert.equal(button('db', 'reconnect').hasAttribute('disabled'), true);
    assert.equal(button('db', 'reconnect').getAttribute('aria-busy'), 'true');
    assert.equal(button('db', 'enable').hasAttribute('disabled'), true);
    assert.match(button('db', 'reconnect').textContent, /Reconnecting/);
    assert.ok(one(button('db', 'reconnect'), '.icon-spinner'));
    holdReconnect();
    await settle();
    assert.equal(button('db', 'reconnect').hasAttribute('disabled'), false);
    assert.equal(button('db', 'reconnect').textContent, 'Reconnect');
  });

  it('gives the focus back to the button a keyboard user pressed once the call ends', async () => {
    holdReconnect = () => {};
    show([server('db', 'failed', { error: 'x' })]);
    button('db', 'reconnect').focus();
    button('db', 'reconnect').click();
    await settle();
    holdReconnect();
    await settle();
    assert.equal(focused(), button('db', 'reconnect'));
  });

  it('does not take the focus from where the user moved meanwhile', async () => {
    holdReconnect = () => {};
    show([server('db', 'failed', { error: 'x' })]);
    button('db', 'reconnect').focus();
    button('db', 'reconnect').click();
    await settle();
    const elsewhere = document.createElement('input');
    elsewhere.focus();
    holdReconnect();
    await settle();
    assert.equal(focused(), elsewhere);
  });

  it('drops the answer of a call that finishes after another session came on screen', async () => {
    holdReconnect = () => {};
    reconnectResult = { ok: false, code: 'failed', message: 'Session A broke' };
    show([server('db', 'failed', { error: 'x' })], { session: 'a' });
    button('db', 'reconnect').click();
    await settle();
    show([server('db', 'failed', { error: 'x' })], { session: 'b' });
    holdReconnect();
    await settle();
    assert.equal(row('db').querySelector('[role="alert"]'), null);
    assert.equal(button('db', 'reconnect').hasAttribute('disabled'), false);
  });

  it('shows a refusal as an alert on that server and clears it on the next try', async () => {
    reconnectResult = { ok: false, code: 'rate_limited', message: 'Wait a moment' };
    show([server('db', 'failed', { error: 'x' })]);
    button('db', 'reconnect').click();
    await settle();
    const alert = one(row('db'), '[role="alert"]');
    assert.equal(alert.textContent, 'Wait a moment');
    reconnectResult = ANSWERED;
    button('db', 'reconnect').click();
    await settle();
    assert.equal(row('db').querySelector('[role="alert"]'), null);
  });

  const toggles = new Map([
    ['disables a live server', ['connected', 'enable db false']],
    ['enables a disabled server', ['disabled', 'enable db true']],
  ]);
  for (const [name, [status, call]] of toggles) {
    it(name, async () => {
      show([server('db', /** @type {any} */ (status))]);
      button('db', 'enable').click();
      await settle();
      assert.deepEqual(calls, [call]);
    });
  }
});

describe('mcp panel sign out', () => {
  it('is offered only to a server that has a sign in to clear', () => {
    show([server('crm', 'connected', { signOut: true }), server('db', 'connected')]);
    assert.equal(button('crm', 'signout').textContent, 'Sign out');
    assert.equal(row('db').querySelector('[data-action="signout"]'), null);
  });

  it('signs out, disables the buttons and spins until the answer arrives', async () => {
    holdSignOut = () => {};
    show([server('crm', 'connected', { signOut: true })]);
    button('crm', 'signout').click();
    await settle();
    assert.deepEqual(calls, ['signout crm']);
    assert.equal(button('crm', 'signout').hasAttribute('disabled'), true);
    assert.equal(button('crm', 'signout').getAttribute('aria-busy'), 'true');
    assert.equal(button('crm', 'reconnect').hasAttribute('disabled'), true);
    assert.match(button('crm', 'signout').textContent, /Signing out/);
    assert.ok(one(button('crm', 'signout'), '.icon-spinner'));
    holdSignOut();
    await settle();
    assert.equal(button('crm', 'signout').hasAttribute('disabled'), false);
    assert.equal(button('crm', 'signout').textContent, 'Sign out');
  });

  it('shows a refusal as an alert on that server', async () => {
    signOutResult = { ok: false, code: 'auth_failed', message: 'Could not sign out' };
    show([server('crm', 'connected', { signOut: true })]);
    button('crm', 'signout').click();
    await settle();
    assert.equal(one(row('crm'), '[role="alert"]').textContent, 'Could not sign out');
  });

  it('offers the sign in once the server needs one', () => {
    show([server('crm', 'connected', { signOut: true })]);
    show([server('crm', 'needs-auth', { signIn: 'browser' })]);
    assert.equal(row('crm').querySelector('[data-action="signout"]'), null);
    assert.equal(button('crm', 'signin').textContent, 'Sign in');
  });
});

describe('mcp panel sign in', () => {
  const needsAuth = () => [server('crm', 'needs-auth', { signIn: 'browser' })];

  it('gives a server that signs in elsewhere the steps for a terminal, with a copy button', () => {
    show([server('crm', 'needs-auth')]);
    assert.match(row('crm').textContent, /terminal on the host/);
    assert.ok(row('crm').textContent.includes('/mcp'));
    assert.equal(row('crm').querySelector('[data-action="signin"]'), null);
    assert.ok(
      all(row('crm'), 'button').some((entry) =>
        /^Copy /.test(entry.getAttribute('aria-label') ?? ''),
      ),
    );
  });

  it('offers no sign in for a server that does not need one', () => {
    show([server('crm', 'connected', { signIn: 'browser' })]);
    assert.equal(row('crm').querySelector('[data-action="signin"]'), null);
  });

  it('starts the flow and shows the link, its host and the paste field', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    assert.deepEqual(calls, ['signin crm']);
    const link = one(row('crm'), 'a');
    assert.equal(link.getAttribute('href'), 'https://auth.example/authorize?x=1');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
    assert.match(link.textContent, /auth\.example/);
    assert.ok(one(row('crm'), 'input'));
  });

  it('hands the pasted address over, then waits for the server to connect', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    one(row('crm'), 'input').value = '  http://localhost:1/cb?code=1  ';
    button('crm', 'finish').click();
    await settle();
    assert.deepEqual(calls, ['signin crm', 'finish crm http://localhost:1/cb?code=1']);
    assert.match(row('crm').textContent, /Signed in/);
  });

  it('submits on Enter in the field, and ignores an empty field', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    const field = one(row('crm'), 'input');
    field.dispatchEvent(fakeEvent('keydown', { key: 'Enter', isComposing: false }));
    await settle();
    assert.deepEqual(calls, ['signin crm']);
    field.value = 'http://localhost:1/cb';
    field.dispatchEvent(fakeEvent('keydown', { key: 'Enter', isComposing: true }));
    await settle();
    assert.deepEqual(calls, ['signin crm']);
    field.dispatchEvent(fakeEvent('keydown', { key: 'Enter', isComposing: false }));
    await settle();
    assert.deepEqual(calls, ['signin crm', 'finish crm http://localhost:1/cb']);
  });

  it('keeps the form open with the reason when the address is wrong', async () => {
    finishResult = { ok: false, code: 'bad_callback', message: 'That address is not right' };
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    one(row('crm'), 'input').value = 'nonsense';
    button('crm', 'finish').click();
    await settle();
    assert.match(one(row('crm'), '[role="alert"]').textContent, /not right/);
    assert.ok(button('crm', 'finish'));
    assert.equal(button('crm', 'finish').hasAttribute('disabled'), false);
  });

  it('offers a fresh start when the flow is over', async () => {
    finishResult = { ok: false, code: 'no_auth_flow', message: 'Start again' };
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    one(row('crm'), 'input').value = 'http://localhost:1/cb';
    button('crm', 'finish').click();
    await settle();
    assert.equal(button('crm', 'signin').textContent, 'Try again');
    assert.match(row('crm').textContent, /Start again/);
  });

  it('shows a refused start with a way to retry', async () => {
    signInResult = { ok: false, code: 'auth_unavailable', message: 'Not available here' };
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    assert.match(one(row('crm'), '[role="alert"]').textContent, /Not available here/);
    assert.equal(button('crm', 'signin').textContent, 'Try again');
  });

  it('finishes by itself for a connector that signs in on its own site', async () => {
    signInResult = {
      ok: true,
      result: {
        status: 'pending',
        authUrl: 'https://claude.ai/x',
        paste: false,
        openedOnHost: false,
        expiresAt: Date.now() + 60_000,
        servers: [],
      },
    };
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    assert.equal(row('crm').querySelector('input'), null);
    assert.match(row('crm').textContent, /updates by itself/);
  });

  it('says the host opened the page, and keeps the paste as a fallback', async () => {
    signInResult = {
      ok: true,
      result: {
        status: 'pending',
        authUrl: 'https://auth.example/authorize?x=1',
        paste: true,
        openedOnHost: true,
        expiresAt: Date.now() + 60_000,
        servers: [],
      },
    };
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    assert.match(
      one(row('crm'), '[role="status"]').textContent,
      /opened in your browser from the host/,
    );
    assert.equal(one(row('crm'), 'a').textContent.startsWith('Open it again'), true);
    assert.match(row('crm').textContent, /Still waiting after signing in\?/);
    assert.notEqual(row('crm').querySelector('input'), null);
  });

  it('explains the page that cannot connect when the host did not open it', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    assert.match(row('crm').textContent, /cannot connect: that is expected/);
    assert.equal(one(row('crm'), 'a').textContent.startsWith('Open sign in page'), true);
  });

  it('refuses to link an address that is not a web address', async () => {
    signInResult = {
      ok: true,
      result: {
        status: 'pending',
        authUrl: 'javascript:alert(1)',
        paste: true,
        openedOnHost: false,
        expiresAt: Date.now() + 60_000,
        servers: [],
      },
    };
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    assert.equal(row('crm').querySelector('a'), null);
    assert.match(one(row('crm'), '[role="alert"]').textContent, /cannot be opened/);
  });

  it('cancels back to the start', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    button('crm', 'cancel').click();
    assert.equal(button('crm', 'signin').textContent, 'Sign in');
    assert.equal(row('crm').querySelector('input'), null);
  });

  it('gives up when the sign in takes too long', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    mock.timers.tick(61_000);
    assert.match(row('crm').textContent, new RegExp(EXPIRED));
    assert.equal(button('crm', 'signin').textContent, 'Try again');
  });

  it('forgets the flow once the server stops needing a sign in', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    show([server('crm', 'connected', { signIn: 'browser' })]);
    show(needsAuth());
    assert.equal(button('crm', 'signin').textContent, 'Sign in');
  });

  it('clears the pasted address when the panel switches session', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    one(row('crm'), 'input').value = 'http://localhost:1/cb?code=secret';
    show(needsAuth(), { session: 's2' });
    assert.ok(!panel.el.textContent.includes('secret'));
    assert.equal(row('crm').querySelector('input'), null);
  });

  it('keeps focus in the address field across a redraw', async () => {
    show(needsAuth());
    button('crm', 'signin').click();
    await settle();
    one(row('crm'), 'input').focus();
    const typed = one(row('crm'), 'input');
    show([server('crm', 'needs-auth', { signIn: 'browser', toolCount: 5 })]);
    assert.equal(focused(), one(row('crm'), 'input'));
    assert.equal(one(row('crm'), 'input'), typed);
  });
});
