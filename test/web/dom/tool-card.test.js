import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { event, resetCounter } from '../helpers/wire-events.js';
import { toolItem } from '../helpers/items.js';
import { all, fakeEvent, installDom, one } from './dom.js';

installDom();
const { renderToolCard } = await import('../../../src/web/js/ui/tool-card.js');
const { transcriptFromEvents } = await import('../../../src/web/js/lib/transcript.js');
const { COLLAPSED_RESULT_LINES } = await import('../../../src/web/js/constants.js');

/** @typedef {import('../../../src/protocol.js').SessionEvent} SessionEvent */

/**
 * @param {string} toolUseId
 * @param {string} name
 * @param {Record<string, unknown>} input
 * @param {SessionEvent[]} [more]
 * @returns {import('../../../src/web/js/lib/transcript.js').Transcript}
 */
function transcriptOf(toolUseId, name, input, more = []) {
  return transcriptFromEvents(
    's1',
    [
      event(
        'tool_use',
        { toolUseId, parentToolUseId: null, uuid: `u-${toolUseId}`, name, input },
        1,
      ),
      ...more.map((entry, index) => ({ ...entry, seq: index + 2 })),
    ],
    false,
    '/work',
    null,
  );
}

/**
 * @param {string} toolUseId
 * @param {Record<string, unknown>} [extra]
 */
const result = (toolUseId, extra = {}) =>
  event('tool_result', {
    toolUseId,
    uuid: `r-${toolUseId}`,
    isError: false,
    text: 'ok',
    truncated: false,
    ...extra,
  });

/**
 * @param {import('../../../src/web/js/lib/transcript.js').Transcript} transcript
 * @param {Node|null} [previous]
 * @param {string} [key]
 * @returns {any}
 */
function card(transcript, previous = null, key = 't:t1') {
  return renderToolCard(
    toolItem(transcript, key),
    { cwd: '/work', liveTasks: new Set(), items: transcript.items },
    previous,
  );
}

/** @param {any} node */
function open(node) {
  node.open = true;
  node.dispatchEvent(fakeEvent('toggle'));
}

const body = (/** @type {any} */ node) => one(node, '.tool-body');
const longText = (/** @type {number} */ count) =>
  Array.from({ length: count }, (_slot, index) => `row ${index}`).join('\n');

beforeEach(() => {
  installDom();
  resetCounter();
});

describe('tool card', () => {
  it('is a closed details element with a summary', () => {
    const node = card(transcriptOf('t1', 'Bash', { command: 'ls -la' }));
    assert.equal(node.tagName, 'DETAILS');
    assert.equal(node.open, false);
    assert.match(one(node, 'summary').textContent, /ls -la/);
  });

  it('builds the body only when first opened, and only once', () => {
    const node = card(transcriptOf('t1', 'Bash', { command: 'ls -la' }, [result('t1')]));
    assert.equal(body(node).childNodes.length, 0);
    open(node);
    const built = body(node).childNodes.length;
    assert.ok(built > 0);
    assert.match(body(node).textContent, /ls -la/);
    open(node);
    assert.equal(body(node).childNodes.length, built);
  });

  it('rebuilds an open card with its body and keeps it open', () => {
    const first = card(transcriptOf('t1', 'Bash', { command: 'ls' }));
    open(first);
    const next = card(transcriptOf('t1', 'Bash', { command: 'ls' }, [result('t1')]), first);
    assert.equal(next.open, true);
    assert.match(body(next).textContent, /ok/);
  });

  it('leaves a card that was closed closed', () => {
    const first = card(transcriptOf('t1', 'Bash', { command: 'ls' }));
    const next = card(transcriptOf('t1', 'Bash', { command: 'ls' }, [result('t1')]), first);
    assert.equal(next.open, false);
    assert.equal(body(next).childNodes.length, 0);
  });

  const statuses = new Map([
    ['running', { more: [], want: 'tool-running' }],
    ['done', { more: [result('t1')], want: 'tool-done' }],
    ['failed', { more: [result('t1', { isError: true })], want: 'tool-error' }],
    [
      'denied',
      {
        more: [
          event('permission_request', {
            requestId: 'r1',
            kind: 'tool',
            toolUseId: 't1',
            toolName: 'Bash',
            input: {},
            title: null,
            displayName: null,
            description: null,
            decisionReason: null,
            blockedPath: null,
            agentId: null,
            canAlwaysAllow: false,
            alwaysAllowLabel: null,
            defaultToNo: false,
            url: null,
            message: null,
          }),
          event('permission_resolved', { requestId: 'r1', decision: 'deny' }),
        ],
        want: 'tool-denied',
      },
    ],
  ]);
  for (const [name, { more, want }] of statuses) {
    it(`marks a ${name} tool`, () => {
      const node = card(transcriptOf('t1', 'Bash', { command: 'ls' }, /** @type {any} */ (more)));
      assert.ok(node.classList.contains(want));
    });
  }

  const launched = () =>
    transcriptOf('t1', 'Agent', { description: 'Explore', prompt: 'look' }, [
      result('t1', { backgroundTaskId: 'a1' }),
    ]);
  const backgroundCases = new Map([
    ['while its task runs', { liveTasks: new Set(['a1']), want: 'background' }],
    ['once its task has ended', { liveTasks: new Set(['other']), want: 'done' }],
  ]);
  for (const [name, { liveTasks, want }] of backgroundCases) {
    it(`marks a tool launched in the background ${name}`, () => {
      const transcript = launched();
      const node = renderToolCard(
        toolItem(transcript, 't:t1'),
        { cwd: '/work', liveTasks, items: transcript.items },
        null,
      );
      assert.ok(node.classList.contains(`tool-${want}`));
      assert.ok(one(node, '.tool-status').classList.contains(`status-${want}`));
    });
  }

  it('updates a background card in place when its task ends', () => {
    const transcript = launched();
    const item = toolItem(transcript, 't:t1');
    const ctx = (/** @type {string[]} */ ids) => ({
      cwd: '/work',
      liveTasks: new Set(ids),
      items: transcript.items,
    });
    const first = renderToolCard(item, ctx(['a1']), null);
    open(first);
    const second = renderToolCard(item, ctx([]), first);
    assert.equal(second, first);
    assert.ok(second.classList.contains('tool-done'));
    assert.ok(one(second, '.tool-status').classList.contains('status-done'));
  });

  it('shows the seconds a running tool has taken', () => {
    const base = transcriptOf('t1', 'Bash', { command: 'sleep 9' });
    const item = { ...toolItem(base, 't:t1'), progressSeconds: 4.4 };
    const node = renderToolCard(
      item,
      { cwd: '/work', liveTasks: new Set(), items: base.items },
      null,
    );
    assert.equal(one(node, '.tool-elapsed').textContent, '4s');
  });

  it('updates a running card in place when only the progress changed', () => {
    const base = transcriptOf('t1', 'Bash', { command: 'sleep 9' });
    const render = (/** @type {number|null} */ seconds, /** @type {Node|null} */ previous) =>
      renderToolCard(
        { ...toolItem(base, 't:t1'), progressSeconds: seconds, rev: seconds ?? 0 },
        { cwd: '/work', liveTasks: new Set(), items: base.items },
        previous,
      );
    const first = render(null, null);
    open(first);
    assert.equal(first.querySelector('.tool-elapsed'), null);
    const code = one(first, '.tool-command');
    const second = render(4.4, first);
    assert.equal(second, first);
    assert.equal(one(second, '.tool-elapsed').textContent, '4s');
    assert.equal(one(second, '.tool-command'), code);
    assert.equal(render(5.2, second), first);
    assert.equal(one(first, '.tool-elapsed').textContent, '5s');
  });

  it('updates the status of a card in place, and rebuilds it once the result arrives', () => {
    const running = transcriptOf('t1', 'Bash', { command: 'ls' });
    const first = card(running);
    const awaiting = { ...toolItem(running, 't:t1'), requestId: 'r1', rev: 2 };
    const second = renderToolCard(
      awaiting,
      { cwd: '/work', liveTasks: new Set(), items: running.items },
      first,
    );
    assert.equal(second, first);
    assert.ok(second.classList.contains('tool-awaiting'));
    const done = card(transcriptOf('t1', 'Bash', { command: 'ls' }, [result('t1')]), first);
    assert.notEqual(done, first);
    assert.ok(done.classList.contains('tool-done'));
  });

  it('shows hidden characters in the summary spelled out', () => {
    const node = card(transcriptOf('t1', 'Read', { file_path: '/work/a‮txt.md' }));
    assert.match(one(node, 'summary').textContent, /⟨U\+202E⟩/);
  });

  it('shows the changed line counts of an edit in its summary, and the rows when opened', () => {
    const node = card(
      transcriptOf('t1', 'Edit', {
        file_path: '/work/a.js',
        old_string: 'one\ntwo',
        new_string: 'one\n2\n3',
      }),
    );
    assert.equal(one(node, '.stat-add').textContent, '+2');
    assert.equal(one(node, '.stat-del').textContent, '−1');
    open(node);
    assert.equal(all(body(node), '.diff-row').length, 4);
  });

  it('colours a command, a JSON input and the lines of an edit in a known language', () => {
    /** @type {Record<string, {name: string, input: Record<string, unknown>, coloured: boolean}>} */
    const cases = {
      'a Bash command': { name: 'Bash', input: { command: 'ls -la | wc -l' }, coloured: true },
      'an unknown tool input': { name: 'Mystery', input: { level: 3 }, coloured: true },
      'an edit of a JavaScript file': {
        name: 'Edit',
        input: { file_path: '/work/a.js', old_string: 'let a = 1;', new_string: 'const a = 2;' },
        coloured: true,
      },
      'an edit of a file in no bundled language': {
        name: 'Edit',
        input: { file_path: '/work/a.txt', old_string: 'let a = 1;', new_string: 'const a = 2;' },
        coloured: false,
      },
    };

    for (const [name, { name: tool, input, coloured }] of Object.entries(cases)) {
      const node = card(transcriptOf('t1', tool, input));
      open(node);
      const spans = all(body(node), 'span');
      assert.equal(
        spans.some((span) => span.className.startsWith('syn-')),
        coloured,
        name,
      );
    }
  });

  it('flags a truncated input and a truncated result', () => {
    const base = transcriptOf('t1', 'Bash', { command: 'ls' }, [result('t1', { truncated: true })]);
    const item = { ...toolItem(base, 't:t1'), truncated: true };
    const node = renderToolCard(
      item,
      { cwd: '/work', liveTasks: new Set(), items: base.items },
      null,
    );
    open(node);
    const badges = all(body(node), '.badge').map((badge) => badge.textContent);
    assert.ok(badges.includes('input truncated by server'));
    assert.ok(badges.includes('truncated by server'));
  });

  it('lists the steps a subagent took', () => {
    const transcript = transcriptFromEvents(
      's1',
      [
        event('tool_use', {
          toolUseId: 'agent',
          parentToolUseId: null,
          uuid: 'a',
          name: 'Agent',
          input: {},
        }),
        event('tool_use', {
          toolUseId: 'inner',
          parentToolUseId: 'agent',
          uuid: 'b',
          name: 'Bash',
          input: { command: 'npm test' },
        }),
        event('text', {
          blockId: 'b1',
          parentToolUseId: 'agent',
          uuid: 'c',
          text: 'checked\nmore',
        }),
      ],
      false,
      '/work',
      null,
    );
    const node = card(transcript, null, 't:agent');
    open(node);
    const steps = all(one(body(node), '.tool-children'), 'li');
    assert.equal(steps.length, 2);
    assert.match(steps[0].textContent, /npm test/);
    assert.equal(steps[1].textContent, 'checked');
  });

  it('shows a new status on a step whose approval changed', () => {
    const transcript = transcriptFromEvents(
      's1',
      [
        event('tool_use', {
          toolUseId: 'agent',
          parentToolUseId: null,
          uuid: 'a',
          name: 'Agent',
          input: {},
        }),
        event('tool_use', {
          toolUseId: 'inner',
          parentToolUseId: 'agent',
          uuid: 'b',
          name: 'Bash',
          input: { command: 'npm test' },
        }),
      ],
      false,
      '/work',
      null,
    );
    const inner = toolItem(transcript, 't:inner');
    const asking = { ...transcript.items, 't:inner': { ...inner, requestId: 'r1', rev: 1 } };
    const first = renderToolCard(
      toolItem(transcript, 't:agent'),
      { cwd: '/work', liveTasks: new Set(), items: asking },
      null,
    );
    open(first);
    assert.ok(one(one(body(first), '.tool-children'), '.status-awaiting'));
    const approved = {
      ...transcript.items,
      't:inner': { ...inner, requestId: 'r1', decision: /** @type {const} */ ('allow'), rev: 2 },
    };
    const second = renderToolCard(
      toolItem(transcript, 't:agent'),
      { cwd: '/work', liveTasks: new Set(), items: approved },
      first,
    );
    open(second);
    assert.equal(one(body(second), '.tool-children').querySelector('.status-awaiting'), null);
  });
});

describe('tool card result', () => {
  const longResult = (/** @type {number} */ count) =>
    transcriptOf('t1', 'Bash', { command: 'ls' }, [result('t1', { text: longText(count) })]);

  it('shows a short result whole, with no control', () => {
    const node = card(longResult(COLLAPSED_RESULT_LINES));
    open(node);
    assert.equal(body(node).querySelector('.link-button'), null);
  });

  it('cuts a long result and offers every line', () => {
    const total = COLLAPSED_RESULT_LINES + 20;
    const node = card(longResult(total));
    open(node);
    const more = one(body(node), '.link-button');
    assert.equal(more.textContent, `Show all ${total} lines`);
    assert.equal(
      one(body(node), '.tool-result').textContent.split('\n').length,
      COLLAPSED_RESULT_LINES,
    );
    more.click();
    assert.equal(one(body(node), '.tool-result').textContent.split('\n').length, total);
    assert.equal(body(node).querySelector('.link-button'), null);
  });

  it('keeps the whole result across a rebuild of the card', () => {
    const total = COLLAPSED_RESULT_LINES + 20;
    const first = card(longResult(total));
    open(first);
    one(body(first), '.link-button').click();
    const second = card(longResult(total), first);
    assert.equal(second.open, true);
    assert.equal(one(body(second), '.tool-result').textContent.split('\n').length, total);
    assert.equal(body(second).querySelector('.link-button'), null);
  });
});
