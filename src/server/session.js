import { randomUUID } from 'node:crypto';
import {
  LOG_MAX_BYTES,
  LOG_MAX_EVENTS,
  LOG_REASON_MAX_CHARS,
  MAX_QUEUED_BYTES,
  MAX_QUEUED_MESSAGES,
  PERMISSION_HOOK_TIMEOUT_SECONDS,
  PERMISSION_MODES,
  SHORT_ID_CHARS,
  TITLE_MAX_CHARS,
} from './constants.js';
import { buildDenyRules, buildSandboxDenyRead } from './deny-rules.js';
import { DomainError } from './errors.js';
import { EventLog } from './event-log.js';
import { imageMeta, toContent } from './images.js';
import { createInputQueue } from './input-queue.js';
import { createMcpPanel } from './mcp.js';
import { toContextUsage, toModelOptions } from './models.js';
import { createNormalizer } from './normalize.js';
import { createPermissionBroker } from './permission-broker.js';
import { createScrubber } from './scrub.js';
import { toSkills } from './skills.js';
import { createTrace } from './trace.js';

/** @typedef {import('./sdk.js').Agent} Agent */
/** @typedef {import('./log.js').Logger} Logger */
/** @typedef {import('./normalize.js').Output} Output */
/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../protocol.js').SessionSummary} SessionSummary */
/** @typedef {import('../protocol.js').ProgressData} ProgressData */
/** @typedef {import('../protocol.js').SessionEvent} SessionEvent */
/** @typedef {import('../protocol.js').ImageAttachment} ImageAttachment */
/** @typedef {import('../protocol.js').BackgroundTask} BackgroundTask */
/** @typedef {import('../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../protocol.js').ContextUsage} ContextUsage */
/** @typedef {import('../protocol.js').Skill} Skill */

/**
 * @param {string | undefined} value
 * @returns {PermissionMode | undefined}
 */
const knownMode = (value) => PERMISSION_MODES.find((mode) => mode === value);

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
  #contextTicket = 0;
  #branchTicket = 0;
  #readBranch;
  /** @type {string | null} */
  #gitBranch = null;
  #resumedFromBranch;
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
  #unstarted = 0;
  /** @type {number[]} bytes of every message that waits for its turn, oldest first */
  #queuedSizes = [];
  #prefillTrimmed;
  #turns = 0;
  #lastActivityAt;
  /** @type {PermissionMode} */
  #mode;
  /** @type {string | null} */
  #sdkSessionId = null;
  /** @type {string | null} */
  #model = null;
  /** @type {string | null} */
  #wantedModel;
  /** @type {number | null} */
  #costUsd = null;
  #costBefore = 0;
  /** @type {ContextUsage | null} */
  #context = null;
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
   * @param {import('./host-browser.js').OpenUrl | null} [deps.openUrl] opens an MCP sign in page on the host
   * @param {PermissionMode} deps.permissionMode
   * @param {boolean} deps.resume
   * @param {string | null} deps.resumedFromBranch branch the transcript recorded last, null for a new session
   * @param {(cwd: string) => Promise<string | null>} deps.readBranch
   * @param {string | null} deps.title
   * @param {{events: SessionEvent[], trimmed: boolean} | null} deps.prefill
   * @param {string | null} deps.prompt
   * @param {ImageAttachment[]} deps.images
   * @param {string | null} [deps.model] picked once Claude Code offers it, as after a restart
   * @param {number | null} [deps.costUsd] spent before a restart, which a new Claude Code process does not count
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
    openUrl = null,
    permissionMode,
    resume,
    resumedFromBranch,
    readBranch,
    title,
    prefill,
    prompt,
    images,
    model = null,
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
    this.#now = now;
    this.#onChange = onChange;
    this.#mode = permissionMode;
    this.#wantedModel = model;
    this.#costUsd = costUsd;
    this.#costBefore = costUsd ?? 0;
    this.#readBranch = readBranch;
    this.#resumedFromBranch = resumedFromBranch;
    this.#title = title ?? 'New session';
    this.#titled = title !== null;
    this.#prefillTrimmed = prefill?.trimmed ?? false;
    this.createdAt = now();
    this.#lastActivityAt = this.createdAt;
    this.#log = new EventLog({ maxEvents: LOG_MAX_EVENTS, maxBytes: LOG_MAX_BYTES, now });
    this.broker = createPermissionBroker({
      emit: (event) => this.#log.append(event),
      onChange: () => this.#touch(),
      trace: (title, detail) => this.trace.add('tool', title, detail),
      now,
    });
    this.#query = agent.query({
      prompt: this.#input.iterable,
      options: {
        cwd,
        env,
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        includePartialMessages: true,
        includeHookEvents: true,
        agentProgressSummaries: true,
        permissionMode,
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
      // Claude Code reports system/init only with the first message, and a resumed session may get none for a while
      this.#modelsRequested = true;
      void this.#loadModels();
      void this.#measureContext();
    }
    if (prompt || images.length > 0) {
      this.send(prompt ?? '', images);
    }
    void this.#pump(log);
    void this.#refreshBranch();
  }

  get log() {
    return this.#log;
  }

  get failed() {
    return this.#failed;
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
      status: this.#status(),
      permissionMode: this.#mode,
      model: this.#model,
      gitBranch: this.#gitBranch,
      resumedFromBranch: this.#resumedFromBranch,
      createdAt: this.createdAt,
      lastActivityAt: this.#lastActivityAt,
      turns: this.#turns,
      pending: this.broker.pendingCount(),
      // The first message still waiting for an answer is the one the running turn works on
      queued: this.#turnActive ? Math.max(0, this.#queuedSizes.length - 1) : 0,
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
   * @param {string} text
   * @param {ImageAttachment[]} [images]
   * @returns {string}
   */
  send(text, images = []) {
    if (this.#failed) {
      throw new DomainError('not_live', 'Session has failed; resume it');
    }
    const bytes = images.reduce((sum, image) => sum + image.data.length, text.length);
    this.#assertRoom(bytes);
    const uuid = randomUUID();
    if (!this.#titled) {
      const title = toTitle(text);
      if (title !== '') {
        this.#title = title;
        this.#titled = true;
      }
    }
    this.#log.append({
      type: 'user',
      uuid,
      text,
      ...(images.length > 0 && { images: images.map(imageMeta) }),
    });
    this.#turnActive = true;
    this.#unstarted += 1;
    this.#queuedSizes.push(bytes);
    this.#input.push({
      type: 'user',
      message: { role: 'user', content: toContent(text, images) },
      parent_tool_use_id: null,
      origin: { kind: 'human' },
      uuid,
    });
    this.#touch();
    return uuid;
  }

  async interrupt() {
    const busy = this.#turnActive || this.#unstarted > 0 || this.broker.pendingCount() > 0;
    if (this.#failed || !busy) {
      return;
    }
    this.#interruptRequested = true;
    this.broker.cancelAll();
    try {
      await this.#query.interrupt();
    } catch (err) {
      this.#interruptRequested = false;
      throw err;
    }
    this.#log.append({ type: 'notice', level: 'info', text: 'Interrupted' });
  }

  /**
   * @param {PermissionMode} mode
   * @returns {Promise<PermissionMode>}
   */
  async setMode(mode) {
    if (this.#failed) {
      throw new DomainError('not_live', 'Session has failed; resume it');
    }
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
    const transcriptId = this.#sdkSessionId ?? this.id;
    if (!this.#failed && typeof this.#query.renameSession === 'function') {
      await this.#query.renameSession(title, transcriptId);
    } else {
      await this.#agent.renameSession(transcriptId, title, { dir: this.cwd });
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
      model: this.#model,
      costUsd: this.#costUsd,
    };
  }

  /** @returns {Promise<Skill[]>} */
  async skills() {
    return toSkills(await this.#query.supportedCommands());
  }

  /**
   * @param {string} model a value of the models Claude Code offers
   * @returns {Promise<string>}
   */
  async setModel(model) {
    if (this.#failed) {
      throw new DomainError('not_live', 'Session has failed; resume it');
    }
    if (!this.#models.some((option) => option.value === model)) {
      throw new DomainError('bad_request', 'Claude Code does not offer that model here');
    }
    try {
      await this.#query.setModel(model);
    } catch {
      throw new DomainError('model_rejected', 'Claude Code refused that model');
    }
    this.#model = model;
    this.#onChange();
    void this.#measureContext();
    return model;
  }

  close() {
    if (this.#closing) {
      return;
    }
    this.#closing = true;
    this.broker.cancelAll();
    this.#input.close();
    this.#query.close();
    this.mcp.close();
    for (const listener of this.#goneListeners) {
      listener();
    }
  }

  /** @param {number} bytes */
  #assertRoom(bytes) {
    const queuedBytes = this.#queuedSizes.reduce((sum, size) => sum + size, 0);
    if (this.#queuedSizes.length >= MAX_QUEUED_MESSAGES || queuedBytes + bytes > MAX_QUEUED_BYTES) {
      throw new DomainError(
        'queue_full',
        'Too many messages are waiting for Claude Code; wait for the current turn',
      );
    }
  }

  #status() {
    if (this.#failed) {
      return 'failed';
    }
    if (this.broker.pendingCount() > 0) {
      return 'awaiting';
    }
    if (this.#turnActive) {
      return 'running';
    }
    return this.#tasks.length > 0 ? 'background' : 'idle';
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
        this.trace.addMessage(message);
        for (const output of this.#normalizer.push(message)) {
          this.#apply(output);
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
        this.#model = output.model ?? this.#model;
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
        this.#costUsd = output.costUsd === null ? this.#costUsd : this.#costBefore + output.costUsd;
        this.#turnActive = (output.queuedTurnCount ?? 0) > 0;
        this.#unstarted = 0;
        this.#dropAnswered(output.queuedTurnCount);
        this.#interruptedTurn = this.#interruptRequested && !output.ok;
        this.#interruptRequested = false;
        this.#onChange();
        void this.#measureContext();
        void this.#refreshBranch();
        break;
      case 'working':
        if (!this.#turnActive) {
          this.#turnActive = true;
          this.#onChange();
        }
        break;
      case 'state':
        this.#turnActive = output.state !== 'idle';
        if (output.state === 'idle') {
          this.#interruptRequested = false;
          this.#queuedSizes = [];
        } else {
          // An idle report can still be on its way for the turn before a send, so only a
          // started turn proves that Claude Code took the message
          this.#unstarted = 0;
        }
        this.#onChange();
        break;
    }
  }

  async #loadModels() {
    let infos;
    try {
      infos = await this.#query.supportedModels();
    } catch (err) {
      this.#traceFailure('model list failed', err);
      this.#modelsRequested = false;
      return;
    }
    if (this.#closing || this.#failed) {
      return;
    }
    this.#models = toModelOptions(infos);
    for (const listener of this.#modelListeners) {
      listener(this.#models);
    }
    const wanted = this.#wantedModel;
    this.#wantedModel = null;
    if (
      wanted !== null &&
      wanted !== this.#model &&
      this.#models.some(({ value }) => value === wanted)
    ) {
      this.setModel(wanted).catch((err) => this.#traceFailure('model restore failed', err));
    }
  }

  // Only the newest measure lands, so a late answer to an older one never shows a stale state
  async #measureContext() {
    const ticket = ++this.#contextTicket;
    let usage;
    try {
      usage = await this.#query.getContextUsage({ detail: 'summary' });
    } catch (err) {
      this.#traceFailure('context usage failed', err);
      return;
    }
    if (ticket !== this.#contextTicket || this.#closing || this.#failed) {
      return;
    }
    this.#context = toContextUsage(usage) ?? this.#context;
    this.#onChange();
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

  /**
   * Claude Code folds queued messages into a turn, so only its own count says what still waits.
   * @param {number | null} waiting
   */
  #dropAnswered(waiting) {
    const keep = waiting ?? Math.max(0, this.#queuedSizes.length - 1);
    this.#queuedSizes = this.#queuedSizes.slice(Math.max(0, this.#queuedSizes.length - keep));
  }

  /** @param {string} message */
  #fail(message) {
    if (this.#closing || this.#failed) {
      return;
    }
    this.#failed = true;
    this.#error = message;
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
