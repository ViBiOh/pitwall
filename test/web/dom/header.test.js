import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { summary } from '../helpers/wire-events.js';
import { settle } from '../../helpers/wait.js';
import { fakeEvent, one } from './dom.js';
import { INFO, TWO_HARNESSES, run, sessionState, unstartedState } from './state.js';
import {
  answerHarness,
  calls,
  effortSelect,
  harnessSelect,
  header,
  meter,
  modelSelect,
  pick,
  select,
  setupHeader,
} from './header-harness.js';

/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */

setupHeader();

describe('mode selector', () => {
  it('changes the open live session and nothing else', () => {
    pick(sessionState(), 'acceptEdits');
    assert.deepEqual(calls, ['session s1 acceptEdits']);
  });

  it('shows the mode of the live session, not the one new sessions start in', () => {
    const state = run(
      [{ type: 'stream/sessions', sessions: [summary({ permissionMode: 'default' })] }],
      run(
        [{ type: 'info/loaded', info: INFO, preferredMode: 'plan', preferredHarness: null }],
        sessionState(),
      ),
    );
    header.update(state);
    assert.equal(select().value, 'default');
  });

  it('sets the mode of a session nothing was sent to', () => {
    pick(unstartedState(), 'plan');
    assert.deepEqual(calls, ['session n1 plan']);
  });

  it('sets the mode of the next session from a session that is no longer live', () => {
    const history = run([
      { type: 'info/loaded', info: INFO, preferredMode: null, preferredHarness: null },
      { type: 'route/changed', value: { view: 'session', id: 's9' } },
    ]);
    pick(history, 'plan');
    assert.deepEqual(calls, ['next plan']);
  });

  it('is hidden on the home view and for a failed session', () => {
    header.update(
      run([{ type: 'info/loaded', info: INFO, preferredMode: null, preferredHarness: null }]),
    );
    assert.equal(select().hidden, true);
    header.update(
      run([{ type: 'stream/sessions', sessions: [summary({ status: 'failed' })] }], sessionState()),
    );
    assert.equal(select().hidden, true);
  });

  /** @type {Record<string, [string|null, string]>} */
  const starting = {
    'offers the remembered mode to the next session': ['plan', 'plan'],
    'falls back to the server default for a mode the server does not offer': [
      'bypassPermissions',
      'auto',
    ],
    'falls back to the server default when nothing was picked': [null, 'auto'],
  };
  for (const [name, [preferred, want]] of Object.entries(starting)) {
    it(name, () => {
      header.update(
        run([
          { type: 'info/loaded', info: INFO, preferredMode: preferred, preferredHarness: null },
          { type: 'route/changed', value: { view: 'session', id: 's9' } },
        ]),
      );
      assert.equal(select().value, want);
    });
  }

  it('offers every mode the server allows, each with a hint', () => {
    header.update(sessionState());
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
      ['harness', harnessSelect()],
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

describe('harness selector', () => {
  /** @param {import('../../../src/web/js/lib/state.js').Action[]} actions */
  const withPi = (actions) => run([{ type: 'info/refreshed', info: TWO_HARNESSES }, ...actions]);
  const opened = (/** @type {string} */ sessionId) => ({
    type: /** @type {const} */ ('route/changed'),
    value: /** @type {const} */ ({ view: 'session', id: sessionId }),
  });

  it('is hidden while the server offers one harness', () => {
    header.update(unstartedState());
    assert.equal(harnessSelect().hidden, true);
  });

  it('switches a session nothing was sent to over to the picked harness', async () => {
    header.update(run([{ type: 'info/refreshed', info: TWO_HARNESSES }], unstartedState()));
    assert.deepEqual([harnessSelect().hidden, harnessSelect().disabled], [false, false]);
    assert.equal(harnessSelect().value, 'claude');
    harnessSelect().value = 'pi';
    harnessSelect().dispatchEvent(fakeEvent('change'));
    await settle();
    assert.deepEqual(calls, ['harness n1 pi']);
  });

  it('goes back to the harness in effect when the switch fails', async () => {
    answerHarness(null);
    header.update(run([{ type: 'info/refreshed', info: TWO_HARNESSES }], unstartedState()));
    harnessSelect().value = 'pi';
    harnessSelect().dispatchEvent(fakeEvent('change'));
    await settle();
    assert.equal(harnessSelect().value, 'claude');
  });

  it('shows the harness of a started session without letting it change', () => {
    header.update(
      withPi([{ type: 'stream/sessions', sessions: [summary({ harness: 'pi' })] }, opened('s1')]),
    );
    assert.deepEqual(
      [harnessSelect().hidden, harnessSelect().disabled, harnessSelect().value],
      [false, true, 'pi'],
    );
  });

  /** @type {Record<string, import('../../../src/web/js/lib/state.js').Action[]>} */
  const hidden = {
    'the home view': [],
    'a failed session': [
      { type: 'stream/sessions', sessions: [summary({ status: 'failed' })] },
      opened('s1'),
    ],
    'a past session': [opened('s9')],
  };
  for (const [name, actions] of Object.entries(hidden)) {
    it(`is hidden on ${name}`, () => {
      header.update(withPi(actions));
      assert.equal(harnessSelect().hidden, true);
    });
  }

  it('hides the permission mode of a session whose harness has none', () => {
    header.update(
      withPi([{ type: 'stream/sessions', sessions: [summary({ harness: 'pi' })] }, opened('s1')]),
    );
    assert.equal(select().hidden, true);
  });
});

describe('selectors of a session nothing was sent to', () => {
  /** @param {import('../../../src/protocol.js').ModelOption[]} models */
  const unstarted = (models) =>
    unstartedState([{ type: 'stream/models', sessionId: 'n1', models }]);

  it('set the model and effort before the first message', () => {
    header.update(unstarted(MODELS));
    assert.deepEqual([modelSelect().hidden, effortSelect().hidden], [false, false]);
    effortSelect().value = 'max';
    effortSelect().dispatchEvent(fakeEvent('change'));
    modelSelect().value = 'sonnet';
    modelSelect().dispatchEvent(fakeEvent('change'));
    assert.deepEqual(calls, ['effort n1 max', 'model n1 sonnet']);
  });

  it('are hidden until Claude Code lists the models', () => {
    header.update(unstarted([]));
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
