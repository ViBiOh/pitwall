import { randomUUID } from 'node:crypto';
import {
  EFFORT_LEVELS,
  LOG_MAX_BYTES,
  LOG_MAX_EVENTS,
  LOG_REASON_MAX_CHARS,
  MODEL_TEXT_MAX_CHARS,
  PERMISSION_HOOK_TIMEOUT_SECONDS,
  PERMISSION_MODES,
  SETTING_SOURCES,
  SHORT_ID_CHARS,
  TITLE_MAX_CHARS,
} from './constants.js';
import { buildDenyRules, buildSandboxDenyRead } from './deny-rules.js';
import { DomainError } from './errors.js';
import { EventLog } from './event-log.js';
import { attachmentMeta } from './attachments.js';
import { createInputQueue } from './input-queue.js';
import { createMcpPanel } from './mcp.js';
import { toContextUsage, toModelOptions } from './models.js';
import { createNormalizer } from './normalize.js';
import { createOutbox } from './outbox.js';
import { createPermissionBroker } from './permission-broker.js';
import { createScrubber } from './scrub.js';
import { toSkills } from './skills.js';
import { cleanText } from './text.js';
import { createTrace } from './trace.js';

/** @typedef {import('./sdk.js').Agent} Agent */
/** @typedef {import('./log.js').Logger} Logger */
/** @typedef {import('./normalize.js').Output} Output */
/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../protocol.js').EffortLevel} EffortLevel */
/** @typedef {import('../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../protocol.js').ProgressData} ProgressData */
/** @typedef {import('../protocol.js').SessionEvent} SessionEvent */
/** @typedef {import('../protocol.js').Attachment} Attachment */
/** @typedef {import('../protocol.js').BackgroundTask} BackgroundTask */
/** @typedef {import('../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../protocol.js').ContextUsage} ContextUsage */
/** @typedef {import('../protocol.js').Skill} Skill */

/**
 * @param {string | undefined} value
 * @returns {PermissionMode | undefined}
 */
const knownMode = (value) => PERMISSION_MODES.find((mode) => mode === value);

/**
 * @param {string | null | undefined} value
 * @returns {EffortLevel | undefined}
 */
const knownEffort = (value) => EFFORT_LEVELS.find((level) => level === value);

/** @param {string} text */
const toTitle = (text) => text.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX_CHARS);

export class LiveSession {
  #log;
  #now;
  #onChange;
  #input = createInputQueue();
  #normalizer;
  /** @type {Set<(data: ProgressData) => void>} */
  #progressListeners = new Set();
  /** @type {Set<() => void>} */
  #goneListeners = new Set();
  /** @type {Set<(tasks: BackgroundTask[]) => void>} */
  #taskListeners = new Set();
  /** @type {BackgroundTask[]} */
  #tasks = [];
  /** @type {Set<(models: ModelOption[]) => void>} */
  #modelListeners = new Set();
  /** @type {ModelOption[]} */
  #models = [];
  #modelsRequested = false;
  #started;
  #contextTicket = 0;
  #branchTicket = 0;
  #readBranch;
  /** @type {string | null} */
  #gitBranch = null;
  #scrub;
  #agent;
  #query;
  #title;
  #titled;
  #turnActive = false;
  #failed = false;
  #closing = false;
  #interruptRequested = false;
  #interruptedTurn = false;
  // Sends that Claude Code has not started a turn for yet
  /** @type {Set<string>} */
  #awaitingTurn = new Set();
  // Claude Code reported a running turn that no result or idle report has ended
  #claudeRunning = false;
  #outbox;
  #prefillTrimmed;
  #turns = 0;
  #lastActivityAt;
  #lastTurnEndAt;
  /** @type {PermissionMode} */
  #mode;
  /** @type {string | null} */
  #sdkSessionId = null;
  /** @type {string | null} */
  #model = null;
  /** @type {string | null} */
  #wantedModel;
  // Read from where Claude Code would read it, not reported by Claude Code itself
  #modelGuessed = false;
  /** @type {EffortLevel} */
  #effort;
  /** @type {number | null} */
  #costUsd = null;
  /** @type {ContextUsage | null} */
  #context = null;
  #quota;
  /** @type {string | null} */
  #error = null;

  /**
   * @param {object} deps
   * @param {string} deps.sessionId
   * @param {Agent} deps.agent
   * @param {string} deps.cwd
   * @param {{home: string, stateRoot: string, configDir: string, socketPath: string | null, allowBypass: boolean, claudePath: string | null}} deps.config
   * @param {Record<string, string | undefined>} deps.env
   * @param {string[]} deps.secrets never shown in the trace
   * @param {Logger} deps.log
   * @param {() => number} deps.now
   * @param {() => void} deps.onChange
   * @param {Pick<import('./quota.js').Quota, 'refresh'>} deps.quota the plan limits of the account, which every session reads
   * @param {import('./host-browser.js').OpenUrl | null} [deps.openUrl] opens an MCP sign in page on the host
   * @param {PermissionMode} deps.permissionMode
   * @param {boolean} deps.resume
   * @param {(cwd: string) => Promise<string | null>} deps.readBranch
   * @param {import('./shell.js').CreateShellRunner} deps.createShell
   * @param {string | null} deps.title
   * @param {{events: SessionEvent[], trimmed: boolean} | null} deps.prefill
   * @param {string | null} deps.prompt
   * @param {Attachment[]} deps.attachments
   * @param {boolean} [deps.shell] the prompt is a `!` command
   * @param {string | null} [deps.model] picked once Claude Code offers it, as after a restart
   * @param {EffortLevel} deps.effort
   * @param {number | null} [deps.costUsd] spent before a restart, shown until the first result: a resumed Claude Code carries on from the total its transcript saved
   */
  constructor({
    sessionId,
    agent,
    cwd,
    config,
    env,
    secrets,
    log,
    now,
    onChange,
    quota,
    openUrl = null,
    permissionMode,
    resume,
    readBranch,
    createShell,
    title,
    prefill,
    prompt,
    attachments,
    shell = false,
    model = null,
    effort,
    costUsd = null,
  }) {
    this.id = sessionId;
    this.cwd = cwd;
    this.#agent = agent;
    this.trace = createTrace({ now, secrets });
    this.#scrub = createScrubber(secrets);
    this.#normalizer = createNormalizer({
      mode: 'live',
      now,
      onIgnored: (what) =>
        log.debug(`session ${sessionId.slice(0, SHORT_ID_CHARS)} ignored ${what}`),
    });
    this.#outbox = createOutbox({
      runner: createShell({ env, cwd, scrub: this.#scrub }),
      append: (event) => this.#log.append(event),
      deliver: (uuid, content) => this.#deliver(uuid, content),
      claudeIdle: () =>
        !this.#closing &&
        !this.#failed &&
        !this.#turnActive &&
        this.#awaitingTurn.size === 0 &&
        this.broker.pendingCount() === 0,
      onChange: () => this.#onChange(),
      onActivity: () => this.#touch(),
      trace: (title) => this.trace.add('tool', title, null),
      traceFailure: (title, err) => this.#traceFailure(title, err),
    });
    this.#now = now;
    this.#onChange = onChange;
    this.#quota = quota;
    this.#mode = permissionMode;
    this.#wantedModel = model;
    this.#effort = effort;
    this.#costUsd = costUsd;
    this.#readBranch = readBranch;
    this.#title = title ?? 'New session';
    this.#titled = title !== null;
    this.#started = resume;
    this.#prefillTrimmed = prefill?.trimmed ?? false;
    this.createdAt = now();
    this.#lastActivityAt = this.createdAt;
    this.#lastTurnEndAt = this.createdAt;
    this.#log = new EventLog({ maxEvents: LOG_MAX_EVENTS, maxBytes: LOG_MAX_BYTES, now });
    this.broker = createPermissionBroker({
      emit: (event) => this.#log.append(event),
      onChange: () => {
        this.#touch();
        // A command held back by a request waits for its answer
        this.#outbox.drain();
      },
      trace: (title, detail) => this.trace.add('tool', title, detail),
      now,
    });
    this.#query = agent.query({
      prompt: this.#input.iterable,
      options: {
        cwd,
        env,
        settingSources: [...SETTING_SOURCES],
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        includePartialMessages: true,
        includeHookEvents: true,
        agentProgressSummaries: true,
        permissionMode,
        effort,
        disallowedTools: buildDenyRules(config),
        sandbox: { filesystem: { denyRead: buildSandboxDenyRead(config) } },
        allowDangerouslySkipPermissions: config.allowBypass,
        canUseTool: this.broker.canUseTool,
        onElicitation: this.broker.onElicitation,
        hooks: {
          PreToolUse: [{ hooks: [this.broker.onPreToolUse] }],
          PermissionDenied: [
            { hooks: [this.broker.onPermissionDenied], timeout: PERMISSION_HOOK_TIMEOUT_SECONDS },
          ],
        },
        stderr: (/** @type {string} */ data) => {
          this.trace.add('stderr', 'stderr', data.trimEnd());
          log.debug(`claude[${sessionId.slice(0, SHORT_ID_CHARS)}] ${this.#scrub(data.trimEnd())}`);
        },
        ...(resume ? { resume: sessionId } : { sessionId }),
        ...(config.claudePath && { pathToClaudeCodeExecutable: config.claudePath }),
      },
    });
    this.mcp = createMcpPanel({ query: this.#query, secrets, now, openUrl });
    for (const event of prefill?.events ?? []) {
      this.#log.append(event);
    }
    if (resume) {
      this.#log.append({ type: 'notice', level: 'info', text: 'Resumed session' });
    }
    // Claude Code reports system/init only with the first message, which may not come for a while
    this.#modelsRequested = true;
    void this.#loadModels();
    void this.#measureContext();
    this.#refreshQuota();
    try {
      if (prompt || attachments.length > 0) {
        this.send(prompt ?? '', attachments, { shell });
      }
    } catch (err) {
      // The manager never gets this object, so nobody else could close Claude Code
      this.close();
      throw err;
    }
    void this.#pump(log);
    void this.#refreshBranch();
    void this.#readStartModel(env);
  }

  get log() {
    return this.#log;
  }

  get failed() {
    return this.#failed;
  }

  get started() {
    return this.#started;
  }

  assertLive() {
    if (this.#failed) {
      throw new DomainError('not_live', 'Session has failed; resume it');
    }
    this.#assertOpen();
  }

  #assertOpen() {
    if (this.#closing) {
      throw new DomainError('not_live', 'Session is closed');
    }
  }

  /** @returns {string} the id of the transcript file Claude Code writes */
  get transcriptId() {
    return this.#sdkSessionId ?? this.id;
  }

  get trimmed() {
    return this.#log.evictedThrough > 0 || this.#prefillTrimmed;
  }

  /** @returns {SessionSummary} */
  summary() {
    return {
      id: this.id,
      sdkSessionId: this.#sdkSessionId,
      cwd: this.cwd,
      title: this.#title,
      started: this.#started,
      status: this.#status(),
      permissionMode: this.#mode,
      model: this.#model,
      effort: this.#effort,
      gitBranch: this.#gitBranch,
      createdAt: this.createdAt,
      lastActivityAt: this.#lastActivityAt,
      lastTurnEndAt: this.#lastTurnEndAt,
      turns: this.#turns,
      pending: this.broker.pendingCount(),
      // The first message still waiting for an answer is the one the running turn works on
      queued:
        (this.#turnActive ? Math.max(0, this.#outbox.waitingCount - 1) : 0) +
        this.#outbox.heldCount,
      backgroundTasks: this.#tasks.length,
      attention: this.broker.oldestPending(),
      costUsd: this.#costUsd,
      context: this.#context,
      error: this.#error,
    };
  }

  /** @param {(data: ProgressData) => void} listener */
  onProgress(listener) {
    this.#progressListeners.add(listener);
    return () => this.#progressListeners.delete(listener);
  }

  /** @param {() => void} listener */
  onGone(listener) {
    this.#goneListeners.add(listener);
    return () => this.#goneListeners.delete(listener);
  }

  get tasks() {
    return this.#tasks;
  }

  /** @param {(tasks: BackgroundTask[]) => void} listener */
  onTasks(listener) {
    this.#taskListeners.add(listener);
    return () => this.#taskListeners.delete(listener);
  }

  get models() {
    return this.#models;
  }

  /** @param {(models: ModelOption[]) => void} listener */
  onModels(listener) {
    this.#modelListeners.add(listener);
    return () => this.#modelListeners.delete(listener);
  }

  /**
   * A `!` command waits for everything sent before it, and whatever is sent after it waits for
   * its output, which goes to Claude as one message once the command ends.
   * @param {string} text the command itself when shell is set
   * @param {Attachment[]} [attachments]
   * @param {{shell?: boolean}} [options]
   * @returns {string}
   */
  send(text, attachments = [], { shell = false } = {}) {
    this.assertLive();
    if (shell && (attachments.length > 0 || text.trim() === '')) {
      throw new DomainError('bad_request', 'A shell command needs a command and no attachments');
    }
    this.#outbox.assertRoom(text, attachments);
    const uuid = randomUUID();
    this.#started = true;
    if (!this.#titled) {
      const title = toTitle(shell ? `!${text}` : text);
      if (title !== '') {
        this.#title = title;
        this.#titled = true;
      }
    }
    if (shell) {
      this.#log.append({ type: 'shell', uuid, command: text });
      this.#outbox.holdShell(uuid, text);
    } else {
      this.#log.append({
        type: 'user',
        uuid,
        text,
        ...attachmentMeta(attachments),
      });
      this.#outbox.sendMessage(uuid, text, attachments);
    }
    this.#touch();
    this.#outbox.drain();
    return uuid;
  }

  /**
   * A hard stop: the running command is killed, and nothing queued runs, neither what the server
   * holds nor what Claude Code has queued. Claude Code is asked to stop only when it works: an
   * interrupt it never needed would label a later, unrelated failure as interrupted.
   */
  async interrupt() {
    const claudeBusy =
      this.#turnActive || this.#awaitingTurn.size > 0 || this.broker.pendingCount() > 0;
    if (this.#failed || (!claudeBusy && !this.#outbox.running && this.#outbox.heldCount === 0)) {
      return;
    }
    let dropped = this.#outbox.cancelAll();
    /** @type {string[]} */
    let cancelled = [];
    if (claudeBusy) {
      this.#interruptRequested = true;
      this.broker.cancelAll();
      try {
        const receipt = await this.#query.interrupt({ cancelQueued: true });
        cancelled = receipt?.cancelled ?? [];
        dropped += cancelled.length;
      } catch (err) {
        this.#interruptRequested = false;
        this.#onChange();
        throw err;
      }
    }
    const plural = dropped === 1 ? '' : 's';
    this.#log.append({
      type: 'notice',
      level: 'info',
      text: dropped > 0 ? `Interrupted, ${dropped} queued message${plural} dropped` : 'Interrupted',
    });
    this.#settleCancelled(cancelled);
    this.#onChange();
  }

  /**
   * Claude Code reports nothing for a message it cancelled before starting it. When those were
   * the only sends it had not started and no turn runs, it is idle and no report will say so.
   * @param {string[]} cancelled
   */
  #settleCancelled(cancelled) {
    const before = this.#awaitingTurn.size;
    for (const uuid of cancelled) {
      this.#awaitingTurn.delete(uuid);
    }
    if (
      before === 0 ||
      this.#awaitingTurn.size > 0 ||
      this.#claudeRunning ||
      this.#failed ||
      this.#closing
    ) {
      return;
    }
    this.#turnActive = false;
    this.#interruptRequested = false;
    this.#outbox.forgetQueued();
    this.#outbox.drain();
  }

  /**
   * Claude Code reports the task as stopped, which takes it off the list.
   * @param {string} taskId
   */
  async stopTask(taskId) {
    this.assertLive();
    if (!this.#tasks.some((task) => task.taskId === taskId)) {
      throw new DomainError('not_found', 'No such background task');
    }
    await this.#query.stopTask(taskId);
  }

  /**
   * @param {PermissionMode} mode
   * @returns {Promise<PermissionMode>}
   */
  async setMode(mode) {
    this.assertLive();
    try {
      const result = await this.#query.setPermissionMode(mode);
      this.#mode = knownMode(result?.mode) ?? mode;
    } catch {
      throw new DomainError('mode_rejected', 'Claude Code refused that permission mode');
    }
    // An approval was given for the previous mode
    this.broker.forgetApprovals();
    this.#onChange();
    return this.#mode;
  }

  /**
   * A running Claude Code holds the title in memory, so it is told directly; the transcript file
   * is renamed only when no running Claude Code can take the request.
   * @param {string} title
   */
  async rename(title) {
    this.#assertOpen();
    if (!this.#failed && typeof this.#query.renameSession === 'function') {
      await this.#query.renameSession(title, this.transcriptId);
    } else {
      await this.#agent.renameSession(this.transcriptId, title, { dir: this.cwd });
    }
    this.#title = title;
    this.#titled = true;
    this.#onChange();
  }

  /** @returns {import('./live-list.js').LiveEntry} */
  liveEntry() {
    return {
      id: this.#sdkSessionId ?? this.id,
      permissionMode: this.#mode,
      // A restored model waits for the model list, and a restart meanwhile must keep it
      model: this.#modelGuessed ? this.#wantedModel : (this.#model ?? this.#wantedModel),
      effort: this.#effort,
      costUsd: this.#costUsd,
    };
  }

  /** @returns {Promise<Skill[]>} */
  async skills() {
    this.assertLive();
    return toSkills(await this.#query.supportedCommands());
  }

  /**
   * @param {string} model a value of the models Claude Code offers
   * @returns {Promise<string>}
   */
  async setModel(model) {
    this.assertLive();
    if (!this.#models.some((option) => option.value === model)) {
      throw new DomainError('bad_request', 'Claude Code does not offer that model here');
    }
    try {
      await this.#query.setModel(model);
    } catch {
      throw new DomainError('model_rejected', 'Claude Code refused that model');
    }
    this.#model = model;
    this.#modelGuessed = false;
    this.#onChange();
    void this.#measureContext();
    return model;
  }

  /**
   * A model Claude Code reports by id is matched to the option whose alias stands for it; one
   * matching no option is left to Claude Code, which lowers a level the model does not take.
   * @param {EffortLevel} effort
   * @returns {Promise<EffortLevel>}
   */
  async setEffort(effort) {
    this.assertLive();
    const current = this.#models.find(
      (option) => option.value === this.#model || option.resolved === this.#model,
    );
    if (current !== undefined && !current.efforts.includes(effort)) {
      throw new DomainError('bad_request', 'The model of the session does not take that effort');
    }
    try {
      await this.#query.applyFlagSettings({ effortLevel: effort });
    } catch {
      throw new DomainError('effort_rejected', 'Claude Code refused that effort');
    }
    this.#effort = effort;
    this.#onChange();
    return effort;
  }

  close() {
    if (this.#closing) {
      return;
    }
    this.#closing = true;
    this.#outbox.close();
    this.broker.cancelAll();
    this.#input.close();
    this.#query.close();
    this.mcp.close();
    for (const listener of this.#goneListeners) {
      listener();
    }
  }

  #status() {
    if (this.#failed) {
      return 'failed';
    }
    if (this.broker.pendingCount() > 0) {
      return 'awaiting';
    }
    if (this.#turnActive || this.#outbox.running) {
      return 'running';
    }
    return this.#tasks.length > 0 ? 'background' : 'idle';
  }

  /**
   * @param {string} uuid
   * @param {unknown} content
   */
  #deliver(uuid, content) {
    this.#turnActive = true;
    this.#awaitingTurn.add(uuid);
    this.#input.push({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      origin: { kind: 'human' },
      uuid,
    });
  }

  /** @param {BackgroundTask[]} tasks */
  #setTasks(tasks) {
    this.#tasks = tasks;
    for (const listener of this.#taskListeners) {
      listener(tasks);
    }
    this.#onChange();
  }

  #touch() {
    this.#lastActivityAt = this.#now();
    this.#onChange();
  }

  /** @param {Logger} log */
  async #pump(log) {
    try {
      for await (const message of this.#query) {
        try {
          this.trace.addMessage(message);
          for (const output of this.#normalizer.push(message)) {
            this.#apply(output);
          }
        } catch (err) {
          const reason = this.#scrub(err instanceof Error ? err.message : String(err));
          log.warn(
            `session ${this.id.slice(0, SHORT_ID_CHARS)} could not handle a message: ${reason.slice(0, LOG_REASON_MAX_CHARS)}`,
          );
          this.#traceFailure('message handling failed', err);
        }
      }
      this.#fail('Claude Code exited unexpectedly');
    } catch (err) {
      if (this.#closing) {
        return;
      }
      const reason = this.#scrub(err instanceof Error ? err.message : String(err));
      log.warn(
        `session ${this.id.slice(0, SHORT_ID_CHARS)} failed: ${reason.slice(0, LOG_REASON_MAX_CHARS)}`,
      );
      this.trace.add('error', 'session failed', reason);
      this.#fail(reason);
    }
  }

  /** @param {Output} output */
  #apply(output) {
    switch (output.kind) {
      case 'event': {
        const interrupted = output.event.type === 'turn_end' && this.#interruptedTurn;
        this.#log.append(
          interrupted ? { ...output.event, ok: false, subtype: 'interrupted' } : output.event,
        );
        if (output.event.type === 'turn_end') {
          this.#interruptedTurn = false;
          this.#touch();
          this.#lastTurnEndAt = this.#lastActivityAt;
        }
        break;
      }
      case 'progress':
        for (const listener of this.#progressListeners) {
          listener(output.data);
        }
        break;
      case 'tasks':
        this.#setTasks(output.tasks);
        break;
      case 'meta':
        this.#sdkSessionId = output.sdkSessionId ?? this.#sdkSessionId;
        if (output.model !== undefined) {
          this.#model = output.model;
          this.#modelGuessed = false;
        }
        this.#effort = knownEffort(output.effort) ?? this.#effort;
        this.#mode = knownMode(output.permissionMode) ?? this.#mode;
        this.#onChange();
        if (!this.#modelsRequested) {
          this.#modelsRequested = true;
          void this.#loadModels();
          void this.#measureContext();
        }
        break;
      case 'turn':
        this.#turns += 1;
        this.#costUsd = output.costUsd ?? this.#costUsd;
        this.#turnActive = (output.queuedTurnCount ?? 0) > 0;
        this.#awaitingTurn.clear();
        this.#claudeRunning = (output.queuedTurnCount ?? 0) > 0;
        this.#outbox.dropAnswered(output.queuedTurnCount);
        this.#interruptedTurn = this.#interruptRequested && !output.ok;
        this.#interruptRequested = false;
        this.#onChange();
        void this.#measureContext();
        this.#refreshQuota();
        void this.#refreshBranch();
        // A result without a queued count leaves Claude Code idle as well
        this.#outbox.drain();
        break;
      case 'working':
        this.#claudeRunning = true;
        if (!this.#turnActive) {
          this.#turnActive = true;
          this.#onChange();
        }
        break;
      case 'state':
        this.#turnActive = output.state !== 'idle';
        this.#claudeRunning = output.state !== 'idle';
        if (output.state === 'idle') {
          this.#interruptRequested = false;
          this.#outbox.forgetQueued();
        } else {
          // An idle report can still be on its way for the turn before a send, so only a
          // started turn proves that Claude Code took the message
          this.#awaitingTurn.clear();
        }
        this.#onChange();
        if (output.state === 'idle') {
          this.#outbox.drain();
        }
        break;
      case 'rate_limit':
        this.#refreshQuota();
        break;
    }
  }

  /**
   * Claude Code names its model only in system/init, which comes with the first message, so until
   * then the session shows the one it starts on, read where Claude Code reads it.
   * @param {Record<string, string | undefined>} env
   */
  async #readStartModel(env) {
    let model = env.ANTHROPIC_MODEL || null;
    if (model === null) {
      try {
        const resolved = await this.#agent.resolveSettings({
          cwd: this.cwd,
          settingSources: [...SETTING_SOURCES],
        });
        model = typeof resolved.effective.model === 'string' ? resolved.effective.model : null;
      } catch (err) {
        this.#traceFailure('settings read failed', err);
      }
    }
    if (this.#model !== null || this.#closing || this.#failed) {
      return;
    }
    // A name cleaning would change is not the value Claude Code offers, so the select could not match it
    this.#model =
      model !== null && cleanText(model, MODEL_TEXT_MAX_CHARS) === model ? model : 'default';
    this.#modelGuessed = true;
    this.#onChange();
  }

  async #loadModels() {
    let models;
    try {
      const infos = await this.#query.supportedModels();
      if (this.#closing || this.#failed) {
        return;
      }
      models = toModelOptions(infos);
    } catch (err) {
      this.#traceFailure('model list failed', err);
      this.#modelsRequested = false;
      return;
    }
    this.#models = models;
    for (const listener of this.#modelListeners) {
      listener(this.#models);
    }
    const wanted = this.#wantedModel;
    this.#wantedModel = null;
    if (
      wanted !== null &&
      (this.#modelGuessed || wanted !== this.#model) &&
      this.#models.some(({ value }) => value === wanted)
    ) {
      this.setModel(wanted).catch((err) => this.#traceFailure('model restore failed', err));
    }
  }

  // Only the newest measure lands, so a late answer to an older one never shows a stale state
  async #measureContext() {
    const ticket = ++this.#contextTicket;
    try {
      const usage = await this.#query.getContextUsage({ detail: 'summary' });
      if (ticket !== this.#contextTicket || this.#closing || this.#failed) {
        return;
      }
      this.#context = toContextUsage(usage) ?? this.#context;
    } catch (err) {
      this.#traceFailure('context usage failed', err);
      return;
    }
    this.#onChange();
  }

  #refreshQuota() {
    this.#quota.refresh(() => this.#readUsage());
  }

  async #readUsage() {
    if (
      typeof this.#query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET !== 'function' ||
      this.#closing ||
      this.#failed
    ) {
      return null;
    }
    try {
      return await this.#query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true,
      });
    } catch (err) {
      this.#traceFailure('plan usage failed', err);
      return null;
    }
  }

  // A turn may switch branches; only the newest read lands
  async #refreshBranch() {
    const ticket = ++this.#branchTicket;
    const branch = await this.#readBranch(this.cwd);
    if (ticket !== this.#branchTicket || this.#closing || branch === this.#gitBranch) {
      return;
    }
    this.#gitBranch = branch;
    this.#onChange();
  }

  /**
   * @param {string} title
   * @param {unknown} err
   */
  #traceFailure(title, err) {
    if (!this.#closing) {
      this.trace.add('error', title, err instanceof Error ? err.message : String(err));
    }
  }

  /** @param {string} message */
  #fail(message) {
    if (this.#closing || this.#failed) {
      return;
    }
    this.#failed = true;
    this.#error = message;
    this.#outbox.fail();
    this.#log.append({ type: 'notice', level: 'error', text: message });
    this.broker.cancelAll();
    this.#query.close();
    this.mcp.close();
    if (this.#tasks.length > 0) {
      this.#setTasks([]);
    }
    this.#onChange();
  }
}
