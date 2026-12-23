import { asEffort } from './constants.js';
import { DomainError } from './errors.js';
import { createLatestGate } from './latest.js';
import { createListeners } from './listeners.js';
import { isModelText } from './text.js';

/** @typedef {import('../protocol.js').EffortLevel} EffortLevel */
/** @typedef {import('../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../protocol.js').ContextUsage} ContextUsage */

/**
 * The model, the effort and the context window of one session, as its agent reports them.
 * @param {object} deps
 * @param {Pick<import('./harness.js').Connection, 'models' | 'contextUsage' | 'startModel'>} deps.source
 * @param {string} deps.label names the agent in errors
 * @param {string | null} deps.wantedModel picked once the agent offers it
 * @param {EffortLevel} deps.effort
 * @param {() => boolean} deps.halted the session is closing or failed
 * @param {(title: string, err: unknown) => void} deps.traceFailure
 * @param {() => void} deps.onChange
 * @param {(model: string) => Promise<string>} deps.pickModel switches the session to a model
 */
export function createSessionModels({
  source,
  label,
  wantedModel,
  effort: startEffort,
  halted,
  traceFailure,
  onChange,
  pickModel,
}) {
  /** @type {import('./listeners.js').Listeners<[ModelOption[]]>} */
  const listeners = createListeners();
  const beginContext = createLatestGate();
  /** @type {ModelOption[]} */
  let models = [];
  let modelsRequested = false;
  /** @type {string | null} */
  let model = null;
  /** @type {string | null} */
  let wanted = wantedModel;
  // Read from where the agent would read it, not reported by the agent itself
  let guessed = false;
  let effort = startEffort;
  /** @type {ContextUsage | null} */
  let context = null;

  async function loadModels() {
    let loaded;
    try {
      loaded = await source.models();
    } catch (err) {
      traceFailure('model list failed', err);
      modelsRequested = false;
      return;
    }
    if (halted()) {
      return;
    }
    models = loaded;
    listeners.emit(models);
    const picked = wanted;
    wanted = null;
    if (
      picked !== null &&
      (guessed || picked !== model) &&
      models.some(({ value }) => value === picked)
    ) {
      pickModel(picked).catch((err) => traceFailure('model restore failed', err));
    }
  }

  // Only the newest measure lands, so a late answer to an older one never shows a stale state
  async function measureContext() {
    const isNewest = beginContext();
    try {
      const usage = await source.contextUsage();
      if (!isNewest() || halted()) {
        return;
      }
      context = usage ?? context;
    } catch (err) {
      traceFailure('context usage failed', err);
      return;
    }
    onChange();
  }

  function load() {
    modelsRequested = true;
    void loadModels();
    void measureContext();
  }

  return {
    get model() {
      return model;
    },

    get effort() {
      return effort;
    },

    get context() {
      return context;
    },

    get models() {
      return models;
    },

    /** @param {(models: ModelOption[]) => void} listener */
    onModels: (listener) => listeners.add(listener),

    // The agent may report its model only with the first message, which may not come for a while
    start: load,

    measureContext,

    /** @returns {string | null} what a restart must keep: a restored model waits for the model list */
    liveModel: () => (guessed ? wanted : (model ?? wanted)),

    // Until the agent reports its model, the session shows the one it starts on
    async readStartModel() {
      let start = null;
      try {
        start = await source.startModel();
      } catch (err) {
        traceFailure('settings read failed', err);
      }
      if (model !== null || halted()) {
        return;
      }
      model = isModelText(start) ? start : 'default';
      guessed = true;
      onChange();
    },

    /**
     * The init report: what it carries replaces what was started with. The model list is asked
     * for again when the first ask failed.
     * @param {{model?: string, effort?: string | null}} reported
     */
    reported(reported) {
      if (reported.model !== undefined) {
        model = reported.model;
        guessed = false;
      }
      effort = asEffort(reported.effort) ?? effort;
    },

    ensureLoaded() {
      if (!modelsRequested) {
        load();
      }
    },

    /** @param {string} wantedModel a value of the models the agent offers */
    assertOffered(wantedModel) {
      if (!models.some((option) => option.value === wantedModel)) {
        throw new DomainError('bad_request', `${label} does not offer that model here`);
      }
    },

    /**
     * A model the agent reports by id is matched to the option whose alias stands for it; one
     * matching no option is left to the agent, which lowers a level the model does not take.
     * @param {EffortLevel} level
     */
    assertEffortTaken(level) {
      const current = models.find((option) => option.value === model || option.resolved === model);
      if (current !== undefined && !current.efforts.includes(level)) {
        throw new DomainError('bad_request', 'The model of the session does not take that effort');
      }
    },

    /** @param {string} picked */
    modelSwitched(picked) {
      model = picked;
      guessed = false;
      onChange();
      void measureContext();
    },

    /** @param {EffortLevel} level */
    effortSet(level) {
      effort = level;
      onChange();
    },
  };
}
