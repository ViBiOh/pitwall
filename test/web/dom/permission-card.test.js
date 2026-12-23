import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { APPROVAL_GUARD_MS } from '../../../src/web/js/constants.js';
import { all, fakeEvent, installDom, one } from './dom.js';
import { INFO, TWO_HARNESSES, pendingState } from './state.js';

const { windowOpens } = installDom();
const { createPinned } = await import('../../../src/web/js/ui/permission-card.js');

/**
 * @param {Parameters<typeof pendingState>[0]} requests
 * @returns {{pinned: ReturnType<typeof createPinned>, decisions: string[]}}
 */
function setup(requests) {
  /** @type {string[]} */
  const decisions = [];
  const pinned = createPinned({
    decide: async (sessionId, requestId, body) => {
      decisions.push(`${sessionId}/${requestId}/${JSON.stringify(body)}`);
      return true;
    },
  });
  pinned.update(pendingState(requests));
  return { pinned, decisions };
}

/** @param {ReturnType<typeof createPinned>} pinned */
const textOf = (pinned) => pinned.el.textContent;

beforeEach(() => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  windowOpens.length = 0;
});

afterEach(() => {
  mock.timers.reset();
});

describe('permission card input completeness', () => {
  /** @type {Record<string, {tool: string, input: Record<string, unknown>, shown: string[], danger?: string[]}>} */
  const cases = {
    'a remote agent shows its isolation as a danger flag and every option': {
      tool: 'Agent',
      input: {
        description: 'Explore the repo',
        prompt: 'Look around',
        subagent_type: 'Explore',
        model: 'opus',
        isolation: 'remote',
        run_in_background: true,
      },
      shown: [
        'Isolation: remote',
        'Runs in the background',
        'subagent_type',
        'Explore',
        'model',
        'opus',
        'description',
        'Explore the repo',
      ],
      danger: ['Isolation: remote'],
    },
    'a replace all edit is flagged': {
      tool: 'Edit',
      input: { file_path: '/work/a.js', old_string: 'a', new_string: 'b', replace_all: true },
      shown: ['Replaces every match'],
    },
    'a notebook edit shows its cell options': {
      tool: 'NotebookEdit',
      input: {
        notebook_path: '/work/n.ipynb',
        new_source: 'x',
        cell_id: 'abc123',
        cell_type: 'markdown',
        edit_mode: 'insert',
      },
      shown: ['cell_id', 'abc123', 'cell_type', 'markdown', 'Edit mode: insert'],
      danger: ['Edit mode: insert'],
    },
    'a shell command shows the options around it': {
      tool: 'Bash',
      input: { command: 'make', timeout: 600000, dangerouslyDisableSandbox: true },
      shown: ['timeout', '600000', 'Runs outside the sandbox'],
      danger: ['Runs outside the sandbox'],
    },
    'a web search shows its domain lists': {
      tool: 'WebSearch',
      input: { query: 'node', allowed_domains: ['nodejs.org'], blocked_domains: ['evil.test'] },
      shown: ['allowed_domains', '["nodejs.org"]', 'blocked_domains', '["evil.test"]'],
    },
    'an unknown tool shows all of its input': {
      tool: 'Frobnicate',
      input: { one: 'first', two: 'second' },
      shown: ['one', 'first', 'two', 'second'],
    },
  };

  for (const [name, { tool, input, shown, danger = [] }] of Object.entries(cases)) {
    it(name, () => {
      const { pinned } = setup([{ toolName: tool, input }]);
      const text = textOf(pinned);
      for (const fragment of shown) {
        assert.ok(text.includes(fragment), `"${fragment}" is on the card`);
      }
      const dangerous = all(pinned.el, '.badge.tone-danger').map((badge) => badge.textContent);
      assert.deepEqual(dangerous, danger);
    });
  }

  it('keeps a key the views do show out of the extra rows', () => {
    const { pinned } = setup([{ toolName: 'Bash', input: { command: 'ls', description: 'List' } }]);
    assert.equal(all(pinned.el, '.kv-extras').length, 0);
  });
});

describe('approval guard', () => {
  /** @type {Parameters<typeof pendingState>[0]} */
  const link = [
    {
      kind: 'link',
      toolName: 'mcp__x__auth',
      input: {},
      url: 'https://auth.example/login',
      message: 'Sign in',
      canAlwaysAllow: false,
    },
  ];

  it('ignores a click on the sign in button while the card list has just changed', () => {
    const { pinned, decisions } = setup(link);
    one(pinned.el, '[data-action="allow"]').click();
    assert.deepEqual(decisions, []);
    assert.deepEqual(windowOpens, []);
  });

  it('starts the decision before it opens the sign in window', async () => {
    const { pinned, decisions } = setup(link);
    mock.timers.tick(APPROVAL_GUARD_MS);
    const order = /** @type {string[]} */ ([]);
    const open = globalThis.window.open;
    globalThis.window.open = (...args) => {
      order.push(`open after ${decisions.length} decision`);
      return open(...args);
    };
    one(pinned.el, '[data-action="allow"]').click();
    assert.deepEqual(order, ['open after 1 decision']);
    assert.deepEqual(windowOpens, ['https://auth.example/login']);
    assert.deepEqual(decisions, ['s1/req-1/{"decision":"allow"}']);
    globalThis.window.open = open;
  });

  it('opens nothing for a link that is not http or https', () => {
    const { pinned, decisions } = setup([{ ...link[0], url: 'javascript:alert(1)' }]);
    mock.timers.tick(APPROVAL_GUARD_MS);
    one(pinned.el, '[data-action="allow"]').click();
    assert.deepEqual(decisions, []);
    assert.deepEqual(windowOpens, []);
  });

  it('ignores the keyboard trigger inside the window and honors it after', () => {
    const { pinned, decisions } = setup([{ toolName: 'Bash', input: { command: 'ls' } }]);
    pinned.trigger('allow');
    assert.deepEqual(decisions, []);
    mock.timers.tick(APPROVAL_GUARD_MS);
    pinned.trigger('allow');
    assert.deepEqual(decisions, ['s1/req-1/{"decision":"allow"}']);
  });

  it('ignores a deny click inside the window', () => {
    const { pinned, decisions } = setup([{ toolName: 'Bash', input: { command: 'ls' } }]);
    one(pinned.el, '[data-action="deny"]').click();
    assert.deepEqual(decisions, []);
    mock.timers.tick(APPROVAL_GUARD_MS);
    one(pinned.el, '[data-action="deny"]').click();
    assert.deepEqual(decisions, ['s1/req-1/{"decision":"deny"}']);
  });

  it('starts the window again when the set of pending requests changes', () => {
    const { pinned, decisions } = setup([{ toolName: 'Bash', input: { command: 'ls' } }]);
    mock.timers.tick(APPROVAL_GUARD_MS);
    pinned.update(
      pendingState([
        { toolName: 'Bash', input: { command: 'ls' } },
        { requestId: 'req-2', toolName: 'Bash', input: { command: 'pwd' } },
      ]),
    );
    pinned.trigger('allow');
    assert.deepEqual(decisions, []);
  });
});

describe('deny with feedback', () => {
  it('sends the decision once however many times Enter arrives', () => {
    const { pinned, decisions } = setup([{ toolName: 'Bash', input: { command: 'ls' } }]);
    mock.timers.tick(APPROVAL_GUARD_MS);
    const input = one(one(pinned.el, '.perm-feedback'), 'input');
    input.value = 'use rg';
    input.dispatchEvent(fakeEvent('keydown', { key: 'Enter' }));
    input.dispatchEvent(fakeEvent('keydown', { key: 'Enter' }));
    input.dispatchEvent(fakeEvent('keydown', { key: 'Enter', repeat: true }));
    assert.deepEqual(decisions, ['s1/req-1/{"decision":"deny","message":"use rg"}']);
    assert.equal(input.disabled, true);
  });
});

describe('the agent of the session', () => {
  /** @type {Record<string, [import('./state.js').AppState['info'], string, string]>} */
  const cases = {
    'Claude Code': [INFO, 'Claude Code wants to use Bash', 'Tell Claude Code what to do instead'],
    pi: [TWO_HARNESSES, 'pi wants to use Bash', 'Tell pi what to do instead'],
  };
  for (const [name, [info, title, placeholder]] of Object.entries(cases)) {
    it(`names ${name} in the title and the feedback field`, () => {
      const pinned = createPinned({ decide: async () => true });
      const state = pendingState([{ toolName: 'Bash', input: { command: 'ls' } }]);
      const harness = name === 'pi' ? 'pi' : 'claude';
      pinned.update({
        ...state,
        info,
        sessions: state.sessions.map((session) => ({ ...session, harness })),
      });
      assert.equal(one(pinned.el, 'h3').textContent, title);
      const input = one(one(pinned.el, '.perm-feedback'), 'input');
      assert.deepEqual(
        [input.getAttribute('placeholder'), input.getAttribute('aria-label')],
        [placeholder, `Feedback for ${name === 'pi' ? 'pi' : 'Claude Code'}`],
      );
    });
  }
});

describe('a question', () => {
  const ask = (/** @type {unknown[]} */ options, multiSelect = false) => [
    {
      kind: /** @type {const} */ ('question'),
      toolName: 'AskUserQuestion',
      input: { questions: [{ question: 'Which?', header: 'Pick', multiSelect, options }] },
      canAlwaysAllow: false,
    },
  ];
  const choose = (/** @type {any} */ radio) => {
    radio.checked = true;
    radio.dispatchEvent(fakeEvent('change'));
  };
  const typeOther = (/** @type {any} */ other, /** @type {string} */ text) => {
    other.value = text;
    other.dispatchEvent(fakeEvent('input'));
  };
  const submitAnswers = (/** @type {ReturnType<typeof setup>} */ { pinned }) => {
    mock.timers.tick(APPROVAL_GUARD_MS);
    one(pinned.el, '[data-action="allow"]').click();
  };

  it('shows a card even when an option is not an object', () => {
    const { pinned } = setup(ask([null, 'text', 7, { label: 'Real', description: 'ok' }]));
    assert.equal(all(pinned.el, 'input[type="radio"]').length, 1);
    assert.match(textOf(pinned), /Real/);
  });

  it('keeps a card that cannot be built denyable', async () => {
    const { pinned, decisions } = setup([
      {
        kind: 'question',
        toolName: 'AskUserQuestion',
        input: { questions: [{ question: { toString: 1 }, options: [] }] },
        canAlwaysAllow: false,
      },
    ]);
    mock.timers.tick(APPROVAL_GUARD_MS);
    one(pinned.el, '[data-action="deny"]').click();
    assert.deepEqual(decisions, ['s1/req-1/{"decision":"deny"}']);
  });

  it('answers with the radio picked after text was typed in Other', () => {
    const setupResult = setup(ask([{ label: 'A' }, { label: 'B' }]));
    const radios = all(setupResult.pinned.el, 'input[type="radio"]');
    typeOther(one(setupResult.pinned.el, 'input[placeholder]'), 'mine');
    choose(radios[1]);
    submitAnswers(setupResult);
    assert.deepEqual(setupResult.decisions, [
      's1/req-1/{"decision":"allow","answers":{"Which?":"B"}}',
    ]);
  });

  it('answers with the text typed in Other after a radio was picked', () => {
    const setupResult = setup(ask([{ label: 'A' }, { label: 'B' }]));
    const radios = all(setupResult.pinned.el, 'input[type="radio"]');
    choose(radios[0]);
    typeOther(one(setupResult.pinned.el, 'input[placeholder]'), 'mine');
    assert.equal(radios[0].checked, false);
    submitAnswers(setupResult);
    assert.deepEqual(setupResult.decisions, [
      's1/req-1/{"decision":"allow","answers":{"Which?":"mine"}}',
    ]);
  });

  /** @param {Record<string, unknown>} question */
  const askOne = (question) => [
    {
      kind: /** @type {const} */ ('question'),
      toolName: 'pi extension',
      input: { questions: [{ question: 'Which?', ...question }] },
      canAlwaysAllow: false,
    },
  ];

  it('offers no free text when the question takes only its options', () => {
    const setupResult = setup(
      askOne({ options: [{ label: 'Yes' }, { label: 'No' }], freeText: false, detail: 'sure' }),
    );
    assert.equal(all(setupResult.pinned.el, 'input[type="text"]').length, 0);
    assert.equal(one(setupResult.pinned.el, '.question-detail').textContent, 'sure');
    choose(all(setupResult.pinned.el, 'input[type="radio"]')[1]);
    submitAnswers(setupResult);
    assert.deepEqual(setupResult.decisions, [
      's1/req-1/{"decision":"allow","answers":{"Which?":"No"}}',
    ]);
  });

  it('asks for text alone when the question has no options', () => {
    const setupResult = setup(askOne({ options: [], placeholder: 'a name' }));
    const field = one(setupResult.pinned.el, 'input[type="text"]');
    assert.deepEqual(
      [field.placeholder, field.getAttribute('aria-label')],
      ['a name', 'Answer for Which?'],
    );
    assert.equal(all(setupResult.pinned.el, '.options').length, 0);
    typeOther(field, 'pitwall');
    submitAnswers(setupResult);
    assert.deepEqual(setupResult.decisions, [
      's1/req-1/{"decision":"allow","answers":{"Which?":"pitwall"}}',
    ]);
  });

  it('edits a prefilled text in a text area and sends it as written', () => {
    const setupResult = setup(askOne({ options: [], multiline: true, prefill: 'line\n' }));
    const field = one(setupResult.pinned.el, 'textarea');
    assert.equal(field.value, 'line\n');
    typeOther(field, '  two\nlines\n');
    submitAnswers(setupResult);
    assert.deepEqual(setupResult.decisions, [
      's1/req-1/{"decision":"allow","answers":{"Which?":"  two\\nlines\\n"}}',
    ]);
  });

  it('adds the text of Other to the checked boxes of a multiple choice', () => {
    const setupResult = setup(ask([{ label: 'A' }, { label: 'B' }], true));
    choose(all(setupResult.pinned.el, 'input[type="checkbox"]')[0]);
    typeOther(one(setupResult.pinned.el, 'input[placeholder]'), 'more');
    submitAnswers(setupResult);
    assert.deepEqual(setupResult.decisions, [
      's1/req-1/{"decision":"allow","answers":{"Which?":"A, more"}}',
    ]);
  });
});
