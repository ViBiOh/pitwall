import { ICON_SMALL, MCP_TICK_MS } from '../constants.js';
import { hostOf, plural, revealInvisible, safeHref } from '../lib/format.js';
import { statusLabel, statusTone } from '../lib/mcp.js';
import { IDLE, flowKey, nextFlow } from '../lib/mcp-flow.js';
import { copyButton } from './copy-button.js';
import { make, reconcile, resetReconcile, setChildren } from './dom.js';
import { icon } from './icons.js';
import { isPlainKey } from './keyboard.js';
import { errorLine } from './overlay.js';
import { createPopover } from './popover.js';

/** @typedef {import('../../../protocol.js').McpServerView} McpServerView */
/** @typedef {import('../lib/mcp-flow.js').Flow} Flow */
/** @typedef {import('../lib/mcp-flow.js').FlowEvent} FlowEvent */
/** @typedef {{ok: true, result: any}|{ok: false, code: string, message: string}} Outcome */

/**
 * @param {string} agent
 * @param {string|null} command
 * @returns {string[][]} the parts of each step, the second one of a three part step is code
 */
function terminalStepsOf(agent, command) {
  return [
    command === null
      ? [`Open ${agent} in a terminal on the host.`]
      : ['Run ', command, ' in a terminal on the host.'],
    ['Type ', '/mcp', ' and pick the server.'],
    ['Choose Authenticate and finish signing in.'],
    ['Come back here and press Reconnect.'],
  ];
}

/**
 * @param {object} deps
 * @param {(name: string) => Promise<Outcome>} deps.onReconnect
 * @param {(name: string, enabled: boolean) => Promise<Outcome>} deps.onEnable
 * @param {(name: string) => Promise<Outcome>} deps.onSignIn starts the sign in
 * @param {(name: string, address: string) => Promise<Outcome>} deps.onFinish hands the pasted address over
 * @param {(name: string) => Promise<Outcome>} deps.onSignOut clears the stored sign in
 * @param {() => number} deps.now
 */
export function createMcpPanel({ onReconnect, onEnable, onSignIn, onFinish, onSignOut, now }) {
  const summary = make('p', { class: 'muted mcp-summary' });
  const list = make('ul', { class: 'mcp-list' });
  const popover = createPopover({
    title: 'MCP servers',
    className: 'mcp-panel',
    children: [summary, list],
  });

  /** @type {McpServerView[]} */
  let servers = [];
  let shownOpen = false;
  let toggle = true;
  let agent = 'the agent';
  /** @type {string|null} */
  let command = null;
  /** @type {Map<string, Flow>} */
  let flows = new Map();
  /** @type {Map<string, string>} */
  let busy = new Map();
  /** @type {Map<string, string>} */
  let problems = new Map();
  /** @type {Map<string, ReturnType<typeof setTimeout>>} */
  const expiries = new Map();
  /** @type {Map<string, HTMLInputElement>} */
  const addresses = new Map();
  let shownFor = '';
  /** @type {{name: string, action: string, pressed: Element}|null} the button to give the focus back after a redraw */
  let wanted = null;

  /** @param {string} name */
  const flowOf = (name) => flows.get(name) ?? IDLE;

  /**
   * @param {string} name
   * @param {FlowEvent} event
   */
  function advance(name, event) {
    const before = flowOf(name);
    const after = nextFlow(before, event);
    if (after === before) {
      return;
    }
    flows.set(name, after);
    const timer = expiries.get(name);
    if (timer !== undefined) {
      clearTimeout(timer);
      expiries.delete(name);
    }
    if (after.phase === 'waiting') {
      const wait = Math.max(0, after.expiresAt - now());
      expiries.set(
        name,
        setTimeout(() => {
          advance(name, { type: 'expire', now: now() });
          draw();
        }, wait),
      );
    }
    const input = addresses.get(name);
    if (after.phase !== 'waiting' && input) {
      input.value = '';
    }
  }

  /**
   * @param {string} name
   * @param {string} kind
   * @param {Promise<Outcome>} call
   * @returns {Promise<Outcome|null>} null when another session came on screen meanwhile
   */
  async function work(name, kind, call) {
    const owner = shownFor;
    busy.set(name, kind);
    problems.delete(name);
    const pressed = document.activeElement;
    wanted =
      pressed instanceof HTMLElement && pressed.dataset.action !== undefined
        ? { name, action: pressed.dataset.action, pressed }
        : null;
    draw();
    const outcome = await call;
    if (owner !== shownFor) {
      return null;
    }
    busy.delete(name);
    if (!outcome.ok) {
      problems.set(name, outcome.message);
    }
    return outcome;
  }

  /** @param {string} name */
  async function reconnect(name) {
    if ((await work(name, 'reconnect', onReconnect(name))) !== null) {
      draw();
    }
  }

  /**
   * @param {string} name
   * @param {boolean} enabled
   */
  async function enable(name, enabled) {
    if ((await work(name, 'enable', onEnable(name, enabled))) !== null) {
      draw();
    }
  }

  /** @param {string} name */
  async function signOut(name) {
    if ((await work(name, 'signout', onSignOut(name))) !== null) {
      draw();
    }
  }

  /** @param {string} name */
  async function signIn(name) {
    advance(name, { type: 'start' });
    const outcome = await work(name, 'signin', onSignIn(name));
    if (outcome === null) {
      return;
    }
    if (outcome.ok) {
      advance(name, { type: 'started', result: outcome.result });
    } else {
      problems.delete(name);
      advance(name, { type: 'startFailed', message: outcome.message });
    }
    draw();
  }

  /** @param {string} name */
  async function finish(name) {
    const input = addresses.get(name);
    const address = input?.value.trim() ?? '';
    if (address === '') {
      return;
    }
    advance(name, { type: 'submit' });
    const outcome = await work(name, 'finish', onFinish(name, address));
    if (outcome === null) {
      return;
    }
    if (input) {
      input.value = '';
    }
    if (outcome.ok) {
      advance(name, { type: 'submitted' });
    } else {
      problems.delete(name);
      advance(name, { type: 'submitFailed', code: outcome.code, message: outcome.message });
    }
    draw();
  }

  /** @param {string} name */
  function addressInput(name) {
    let input = addresses.get(name);
    if (!input) {
      input = /** @type {HTMLInputElement} */ (
        make('input', {
          type: 'text',
          class: 'mcp-address',
          placeholder: 'http://localhost:…',
          'aria-label': `Address your browser ended on after signing in to ${revealInvisible(name)}`,
          autocomplete: 'off',
          spellcheck: false,
        })
      );
      const field = input;
      field.addEventListener('keydown', (event) => {
        if (isPlainKey(event, 'Enter')) {
          event.preventDefault();
          finish(name);
        }
      });
      addresses.set(name, field);
    }
    return input;
  }

  /** @returns {HTMLElement} */
  function terminalSteps() {
    return make(
      'div',
      { class: 'mcp-steps' },
      make('p', { class: 'muted' }, 'Sign in from a terminal on the host:'),
      make(
        'ol',
        null,
        terminalStepsOf(agent, command).map((parts) =>
          make(
            'li',
            null,
            parts.map((part, index) => (index === 1 ? make('code', null, part) : part)),
            parts.length === 3 ? copyButton(parts[1], `Copy ${parts[1]}`) : null,
          ),
        ),
      ),
    );
  }

  /**
   * @param {string} name
   * @param {Extract<Flow, {phase: 'waiting'}>} flow
   * @returns {HTMLElement}
   */
  function waitingView(name, flow) {
    const href = safeHref(flow.authUrl);
    const host = href === null ? null : hostOf(href);
    const input = addressInput(name);
    return make(
      'div',
      { class: 'mcp-flow' },
      flow.openedOnHost
        ? make(
            'p',
            { class: 'muted', role: 'status' },
            'The sign in page opened in your browser from the host. Finish there: this updates by itself.',
          )
        : null,
      href === null
        ? errorLine({ text: 'The server sent a sign in address that cannot be opened.' })
        : make(
            'a',
            { class: 'button primary small', href, target: '_blank', rel: 'noopener noreferrer' },
            flow.openedOnHost ? 'Open it again' : 'Open sign in page',
            host === null
              ? null
              : make('span', { class: 'mcp-host' }, ` (${revealInvisible(host)})`),
          ),
      flow.paste
        ? [
            make(
              'label',
              { class: 'field-label' },
              flow.openedOnHost
                ? 'Still waiting after signing in? Paste the address your browser ended on'
                : 'After signing in, your browser shows a page that cannot connect: that is expected. Paste its address here',
              input,
            ),
            make(
              'button',
              {
                type: 'button',
                class: 'secondary small',
                disabled: flow.submitting,
                'data-action': 'finish',
                on: { click: () => finish(name) },
              },
              flow.submitting ? 'Finishing…' : 'Finish sign in',
            ),
          ]
        : make(
            'p',
            { class: 'muted' },
            'Finish signing in on that page. This updates by itself, or press Reconnect.',
          ),
      flow.error === null ? null : errorLine({ text: flow.error }),
      make(
        'button',
        {
          type: 'button',
          class: 'link-button',
          'data-action': 'cancel',
          on: {
            click: () => {
              advance(name, { type: 'cancel' });
              draw();
            },
          },
        },
        'Cancel',
      ),
    );
  }

  /**
   * @param {McpServerView} server
   * @returns {HTMLElement|null}
   */
  function signInView(server) {
    if (server.status !== 'needs-auth') {
      return null;
    }
    if (server.signIn !== 'browser') {
      return terminalSteps();
    }
    const flow = flowOf(server.name);
    if (flow.phase === 'waiting') {
      return waitingView(server.name, flow);
    }
    if (flow.phase === 'done') {
      return make(
        'p',
        { class: 'muted', role: 'status' },
        'Signed in. Waiting for the server to connect…',
      );
    }
    if (flow.phase === 'failed') {
      return errorLine({ text: flow.message });
    }
    return null;
  }

  /** @param {McpServerView} server */
  function renderServer(server) {
    const name = server.name;
    const working = busy.get(name);
    const flow = flowOf(name);
    const reconnecting = working === 'reconnect';
    const signingOut = working === 'signout';
    const meta = [
      server.source === undefined ? null : revealInvisible(server.source),
      plural(server.toolCount, 'tool'),
    ].filter((part) => part !== null);
    const problem = problems.get(name);
    const canSignIn = server.status === 'needs-auth' && server.signIn === 'browser';
    return make(
      'li',
      { class: 'mcp-server', 'data-server': name },
      make(
        'div',
        { class: 'mcp-head' },
        make('span', { class: `mcp-dot tone-${statusTone(server.status)}`, 'aria-hidden': 'true' }),
        make('span', { class: 'mcp-name' }, revealInvisible(name)),
        make(
          'span',
          { class: `chip mcp-badge tone-${statusTone(server.status)}` },
          statusLabel(server.status),
        ),
      ),
      make('p', { class: 'mcp-meta muted' }, meta.join(' · ')),
      server.status === 'failed' && server.error !== undefined
        ? make('p', { class: 'error-text' }, revealInvisible(server.error))
        : null,
      problem === undefined ? null : errorLine({ text: problem }),
      make(
        'div',
        { class: 'mcp-actions' },
        server.status === 'disabled'
          ? null
          : make(
              'button',
              {
                type: 'button',
                class: 'secondary small',
                disabled: working !== undefined,
                'aria-busy': reconnecting ? 'true' : false,
                'data-action': 'reconnect',
                on: { click: () => reconnect(name) },
              },
              reconnecting ? icon('spinner', ICON_SMALL) : null,
              reconnecting ? 'Reconnecting…' : 'Reconnect',
            ),
        toggle
          ? make(
              'button',
              {
                type: 'button',
                class: 'secondary small',
                disabled: working !== undefined,
                'data-action': 'enable',
                on: { click: () => enable(name, server.status === 'disabled') },
              },
              server.status === 'disabled' ? 'Enable' : 'Disable',
            )
          : null,
        server.signOut === true
          ? make(
              'button',
              {
                type: 'button',
                class: 'secondary small',
                disabled: working !== undefined,
                'aria-busy': signingOut ? 'true' : false,
                'data-action': 'signout',
                on: { click: () => signOut(name) },
              },
              signingOut ? icon('spinner', ICON_SMALL) : null,
              signingOut ? 'Signing out…' : 'Sign out',
            )
          : null,
        canSignIn && (flow.phase === 'idle' || flow.phase === 'failed')
          ? make(
              'button',
              {
                type: 'button',
                class: 'primary small',
                disabled: working !== undefined,
                'data-action': 'signin',
                on: { click: () => signIn(name) },
              },
              flow.phase === 'failed' ? 'Try again' : 'Sign in',
            )
          : null,
        canSignIn && flow.phase === 'starting'
          ? make(
              'span',
              { class: 'muted', role: 'status' },
              icon('spinner', ICON_SMALL),
              ' Starting sign in…',
            )
          : null,
      ),
      signInView(server),
    );
  }

  function draw() {
    if (!shownOpen) {
      return;
    }
    const focused = [...addresses].find(([, input]) => input === document.activeElement)?.[0];
    const byName = new Map(servers.map((server) => [server.name, server]));
    /** @param {string} name */
    const serverOf = (name) => /** @type {McpServerView} */ (byName.get(name));
    reconcile(
      list,
      servers.map((server) => server.name),
      (name) => {
        const server = serverOf(name);
        return [
          server.status,
          server.source,
          server.toolCount,
          server.error,
          server.signIn,
          server.signOut,
          toggle,
          agent,
          command,
          busy.get(name),
          problems.get(name),
          flowKey(flowOf(name)),
        ].join('|');
      },
      (name) => renderServer(serverOf(name)),
    );
    if (focused !== undefined) {
      addresses.get(focused)?.focus();
    }
    restoreButtonFocus();
  }

  // A pressed button is replaced by the redraw and the next one is disabled while the call runs,
  // so the focus waits for it to come back
  function restoreButtonFocus() {
    if (wanted === null) {
      return;
    }
    const active = document.activeElement;
    const { name, action, pressed } = wanted;
    if (active !== null && active !== document.body && active !== pressed) {
      wanted = null;
      return;
    }
    const row = Array.from(list.querySelectorAll('li')).find(
      (item) => item.dataset.server === name,
    );
    const target = Array.from(row?.querySelectorAll('button') ?? []).find(
      (candidate) => candidate.dataset.action === action,
    );
    if (target && !target.disabled) {
      target.focus();
    }
    // One last try once the call is over: a button that stays disabled must not pull the focus later
    if (!busy.has(name)) {
      wanted = null;
    }
  }

  /** @type {ReturnType<typeof setInterval>|null} */
  let ticker = null;

  return {
    el: popover.el,
    /**
     * @param {object} view
     * @param {boolean} view.open
     * @param {string} view.sessionId
     * @param {McpServerView[]} view.servers
     * @param {string} view.label summary line for the header
     * @param {boolean} view.toggle the session's agent enables and disables its servers
     * @param {string} view.agent what the UI calls the session's agent
     * @param {string|null} view.command the program that starts the agent in a terminal
     */
    update({
      open,
      sessionId,
      servers: current,
      label,
      toggle: canToggle,
      agent: name,
      command: program,
    }) {
      if (sessionId !== shownFor) {
        shownFor = sessionId;
        for (const timer of expiries.values()) {
          clearTimeout(timer);
        }
        expiries.clear();
        flows = new Map();
        busy = new Map();
        problems = new Map();
        addresses.clear();
        wanted = null;
        servers = [];
        resetReconcile(list);
      }
      shownOpen = open;
      servers = current;
      toggle = canToggle;
      agent = name;
      command = program;
      for (const server of current) {
        if (server.status !== 'needs-auth') {
          advance(server.name, { type: 'cleared' });
        }
      }
      if (open && ticker === null) {
        ticker = setInterval(() => {
          for (const server of servers) {
            advance(server.name, { type: 'expire', now: now() });
          }
          draw();
        }, MCP_TICK_MS);
      } else if (!open && ticker !== null) {
        clearInterval(ticker);
        ticker = null;
      }
      popover.toggle(open, () => {
        setChildren(summary, label);
        draw();
      });
    },
  };
}
