import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { describeTool } from '../../src/web/js/lib/tool-summary.js';

const CWD = '/work/app';

describe('describeTool', () => {
  /** @type {Record<string, [string, Record<string, unknown>, string, string]>} */
  const cases = {
    'Bash with a description': [
      'Bash',
      { command: 'npm test', description: 'Run tests' },
      'Run tests',
      'command',
    ],
    'Bash without a description uses the first line': [
      'Bash',
      { command: 'echo a\necho b' },
      'echo a',
      'command',
    ],
    'Read with a range': [
      'Read',
      { file_path: '/work/app/src/a.js', offset: 10, limit: 20 },
      'src/a.js:10+20',
      'path',
    ],
    'Read of an outside path': ['Read', { file_path: '/etc/hosts' }, '/etc/hosts', 'path'],
    Edit: [
      'Edit',
      { file_path: '/work/app/a.js', old_string: 'a', new_string: 'b' },
      'a.js',
      'diff',
    ],
    Write: ['Write', { file_path: '/work/app/a.js', content: 'x' }, 'a.js', 'diff'],
    NotebookEdit: [
      'NotebookEdit',
      { notebook_path: '/work/app/n.ipynb', new_source: 'x' },
      'n.ipynb',
      'diff',
    ],
    MultiEdit: [
      'MultiEdit',
      { file_path: '/work/app/a.js', edits: [{ old_string: 'a', new_string: 'b' }] },
      'a.js',
      'diff',
    ],
    Glob: ['Glob', { pattern: '**/*.js' }, '**/*.js', 'pairs'],
    'Grep in a path': ['Grep', { pattern: 'foo', path: '/work/app/src' }, 'foo in src', 'pairs'],
    WebFetch: ['WebFetch', { url: 'https://example.com/a/b', prompt: 'p' }, 'example.com', 'pairs'],
    'WebFetch with a bad url': ['WebFetch', { url: 'not a url' }, 'not a url', 'pairs'],
    WebSearch: ['WebSearch', { query: 'node test' }, 'node test', 'pairs'],
    Agent: [
      'Agent',
      { description: 'Explore', subagent_type: 'Explore', prompt: 'look' },
      'Explore · Explore',
      'markdown',
    ],
    Task: ['Task', { description: 'Do it', prompt: 'look' }, 'Do it', 'markdown'],
    TodoWrite: [
      'TodoWrite',
      {
        todos: [
          { content: 'a', status: 'pending' },
          { content: 'b', status: 'completed' },
        ],
      },
      '2 todos',
      'todos',
    ],
    AskUserQuestion: [
      'AskUserQuestion',
      { questions: [{ question: 'Which one?' }] },
      'Which one?',
      'question',
    ],
    ExitPlanMode: ['ExitPlanMode', { plan: '# Plan' }, 'Plan', 'markdown'],
    'MCP tool': ['mcp__github__create_issue', { title: 't' }, 'github · create_issue', 'json'],
    'unknown tool': ['Frobnicate', { a: 1 }, 'Frobnicate', 'json'],
  };

  for (const [name, [tool, input, summary, kind]] of Object.entries(cases)) {
    it(name, () => {
      const description = describeTool(tool, input, CWD);
      assert.equal(description.summary, summary);
      assert.equal(description.detail.kind, kind);
      assert.ok(description.label);
      assert.ok(description.icon);
    });
  }

  it('reveals invisible characters in commands', () => {
    const { detail } = describeTool('Bash', { command: 'ls​ ; rm' }, CWD);
    assert.equal(detail.kind === 'command' && detail.command, 'ls⟨U+200B⟩ ; rm');
  });

  it('flags a Bash call that disables the sandbox or runs in the background', () => {
    const { flags } = describeTool(
      'Bash',
      { command: 'ls', dangerouslyDisableSandbox: true, run_in_background: true },
      CWD,
    );
    assert.deepEqual(
      flags.map((flag) => flag.danger),
      [true, false],
    );
    assert.equal(describeTool('Bash', { command: 'ls' }, CWD).flags.length, 0);
  });

  it('flags a NotebookEdit mode other than replace as dangerous', () => {
    const input = { notebook_path: '/x.ipynb', new_source: 'a', edit_mode: 'delete' };
    assert.equal(describeTool('NotebookEdit', input, CWD).flags[0].danger, true);
    assert.equal(
      describeTool('NotebookEdit', { ...input, edit_mode: 'replace' }, CWD).flags[0].danger,
      false,
    );
  });

  it('falls back to pending for an unknown todo status', () => {
    const { detail } = describeTool(
      'TodoWrite',
      { todos: [{ content: 'a', status: 'completed" onclick="x' }] },
      CWD,
    );
    assert.equal(detail.kind === 'todos' && detail.items[0].status, 'pending');
  });

  it('reveals invisible characters in todos and the Bash description', () => {
    const todos = describeTool(
      'TodoWrite',
      { todos: [{ content: 'a\u202Eb', status: 'pending' }] },
      CWD,
    );
    assert.ok(todos.detail.kind === 'todos' && todos.detail.items[0].text.includes('U+202E'));
    const bash = describeTool('Bash', { command: 'ls', description: 'x\u202Ey' }, CWD);
    assert.ok(bash.detail.kind === 'command' && bash.detail.description.includes('U+202E'));
  });

  it('builds an Edit diff source', () => {
    const { detail } = describeTool(
      'Edit',
      { file_path: 'a', old_string: 'x', new_string: 'y', replace_all: true },
      CWD,
    );
    assert.deepEqual(detail.kind === 'diff' && detail.edits, [
      { before: 'x', after: 'y', replaceAll: true },
    ]);
  });

  it('builds a MultiEdit diff source per entry', () => {
    const { detail } = describeTool(
      'MultiEdit',
      {
        file_path: 'a',
        edits: [
          { old_string: '1', new_string: '2' },
          { old_string: '3', new_string: '4' },
        ],
      },
      CWD,
    );
    assert.equal(detail.kind === 'diff' && detail.edits.length, 2);
  });

  describe('input completeness', () => {
    /**
     * Keys that the views show some other way than by value; the table lists the flag each one raises.
     * @type {Record<string, [string[], Record<string, unknown>, Record<string, string>]>}
     */
    const cases = {
      Bash: [
        ['command', 'description', 'timeout', 'run_in_background', 'dangerouslyDisableSandbox'],
        { run_in_background: true, dangerouslyDisableSandbox: true },
        {
          run_in_background: 'Runs in the background',
          dangerouslyDisableSandbox: 'Runs outside the sandbox',
        },
      ],
      Read: [['file_path', 'offset', 'limit', 'pages'], {}, {}],
      Edit: [
        ['file_path', 'old_string', 'new_string', 'replace_all', 'extra'],
        { replace_all: true },
        { replace_all: 'Replaces every match' },
      ],
      Write: [['file_path', 'content', 'mode'], {}, {}],
      NotebookEdit: [
        ['notebook_path', 'new_source', 'cell_id', 'cell_type', 'edit_mode'],
        { edit_mode: 'replace' },
        { edit_mode: 'Edit mode: replace' },
      ],
      MultiEdit: [['file_path', 'edits', 'extra'], { edits: [{ old_string: '«edits»' }] }, {}],
      Glob: [['pattern', 'path', 'extra'], {}, {}],
      Grep: [
        ['pattern', 'path', 'glob', 'type', 'output_mode', '-i', 'multiline', 'head_limit'],
        {},
        {},
      ],
      WebFetch: [['url', 'prompt', 'extra'], {}, {}],
      WebSearch: [['query', 'allowed_domains', 'blocked_domains'], {}, {}],
      Agent: [
        [
          'description',
          'prompt',
          'subagent_type',
          'model',
          'run_in_background',
          'isolation',
          'extra',
        ],
        { run_in_background: true, isolation: 'remote' },
        { run_in_background: 'Runs in the background', isolation: 'Isolation: remote' },
      ],
      Task: [
        ['description', 'prompt', 'subagent_type', 'model', 'isolation'],
        { isolation: 'worktree' },
        { isolation: 'Isolation: worktree' },
      ],
      TodoWrite: [['todos', 'extra'], { todos: [{ content: '«todos»', status: 'pending' }] }, {}],
      AskUserQuestion: [['questions', 'answers'], { questions: [{ question: '«questions»' }] }, {}],
      ExitPlanMode: [['plan', 'allowedPrompts'], {}, {}],
      mcp__github__create_issue: [['title', 'body', 'labels'], {}, {}],
      Frobnicate: [['one', 'two'], {}, {}],
    };

    for (const [tool, [keys, overrides, flags]] of Object.entries(cases)) {
      it(`${tool} shows every top level input key`, () => {
        const input = Object.fromEntries(keys.map((key) => [key, overrides[key] ?? `«${key}»`]));
        const description = describeTool(tool, input, CWD);
        const visible = JSON.stringify([
          description.summary,
          description.detail,
          description.extras,
        ]);
        const flagTexts = description.flags.map((flag) => flag.text);
        for (const key of keys) {
          if (key in flags) {
            assert.ok(flagTexts.includes(flags[key]), `${key} raises "${flags[key]}"`);
          } else {
            assert.ok(visible.includes(`«${key}»`), `${key} is shown`);
          }
        }
      });
    }

    it('lists extras as key and value rows in input order', () => {
      const { extras } = describeTool(
        'Agent',
        { prompt: 'p', model: 'opus', isolation: 'remote', count: 3, none: null, list: ['a'] },
        CWD,
      );
      assert.deepEqual(extras, [
        ['model', 'opus'],
        ['count', '3'],
        ['none', 'null'],
        ['list', '["a"]'],
      ]);
    });

    it('shows an empty string as quotes and reveals invisible characters', () => {
      const { extras } = describeTool(
        'Read',
        { file_path: 'a', 'x\u202Ey': '', note: 'a\u200Bb' },
        CWD,
      );
      assert.deepEqual(extras, [
        ['x⟨U+202E⟩y', '""'],
        ['note', 'a⟨U+200B⟩b'],
      ]);
    });

    it('has no extras when the views show everything', () => {
      assert.deepEqual(describeTool('Bash', { command: 'ls', description: 'd' }, CWD).extras, []);
      assert.deepEqual(describeTool('mcp__a__b', { x: 1 }, CWD).extras, []);
    });
  });

  describe('flags', () => {
    /** @type {Record<string, [string, Record<string, unknown>, {text: string, danger: boolean}[]]>} */
    const cases = {
      'remote agent isolation is dangerous': [
        'Agent',
        { prompt: 'p', isolation: 'remote' },
        [{ text: 'Isolation: remote', danger: true }],
      ],
      'worktree isolation is only a warning': [
        'Agent',
        { prompt: 'p', isolation: 'worktree' },
        [{ text: 'Isolation: worktree', danger: false }],
      ],
      'a background agent': [
        'Task',
        { prompt: 'p', run_in_background: true },
        [{ text: 'Runs in the background', danger: false }],
      ],
      'a replace all edit': [
        'Edit',
        { file_path: 'a', old_string: 'x', new_string: 'y', replace_all: true },
        [{ text: 'Replaces every match', danger: false }],
      ],
      'a replace all in one MultiEdit entry': [
        'MultiEdit',
        { file_path: 'a', edits: [{ old_string: 'a' }, { old_string: 'b', replace_all: true }] },
        [{ text: 'Replaces every match', danger: false }],
      ],
      'replace_all false raises nothing': ['Edit', { file_path: 'a', replace_all: false }, []],
      'isolation on Bash is not a flag': ['Bash', { command: 'ls', isolation: 'remote' }, []],
    };

    for (const [name, [tool, input, expected]] of Object.entries(cases)) {
      it(name, () => {
        assert.deepEqual(describeTool(tool, input, CWD).flags, expected);
      });
    }

    it('keeps an unrelated key as an extra when the tool has no rule for it', () => {
      const { extras } = describeTool('Bash', { command: 'ls', isolation: 'remote' }, CWD);
      assert.deepEqual(extras, [['isolation', 'remote']]);
    });
  });

  it('survives malformed input', () => {
    for (const tool of [
      'Bash',
      'Read',
      'Edit',
      'MultiEdit',
      'TodoWrite',
      'AskUserQuestion',
      'Agent',
      'mcp__a__b',
    ]) {
      assert.doesNotThrow(() =>
        describeTool(tool, { command: 1, edits: 'x', todos: [null], questions: 7 }, CWD),
      );
    }
  });
});
