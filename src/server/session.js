import { randomUUID } from 'node:crypto';
import {
  EVENT_LOG_MAX_BYTES,
  EVENT_LOG_MAX_EVENTS,
  LOG_REASON_MAX_CHARS,
  TITLE_MAX_CHARS,
  NEW_SESSION_TITLE,
  asPermissionMode,
} from './constants.js';
import { DomainError, errorMessage } from './errors.js';
import { EventLog } from './event-log.js';
import { attachmentMeta } from './attachments.js';
import { createInputQueue } from './input-queue.js';
import { createListeners } from './listeners.js';
import { createMcpPanel } from './mcp.js';
import { createNormalizer } from './normalize.js';
import { createOutbox } from './outbox.js';
import { createPermissionBroker } from './permission-broker.js';
import { createScrubber } from './scrub.js';
import { createSessionBranch } from './session-branch.js';
import { createSessionModels } from './session-models.js';
import { buildQueryOptions } from './session-options.js';
import { createSessionTurns } from './session-turns.js';
import { toSkills } from './skills.js';
import { shortId } from './text.js';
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
/** @typedef {import('../protocol.js').Skill} Skill */

/** @param {string} text */
const toTitle = (text) => text.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX_CHARS);

export class LiveSession {
  #log;
  #now;
  #onChange;
  #input = createInputQueue();
  #normalizer;
  /** @type {import('./listeners.js').Listeners<[ProgressData]>} */
  #progressListeners = createListeners();
  /** @type {import('./listeners.js').Listeners<[]>} */
  #goneListeners = createListeners();
  /** @type {import('./listeners.js').Listeners<[BackgroundTask[]]>} */
  #taskListeners = createListeners();
  /** @type {BackgroundTask[]} */
  #tasks = [];
  #started;
  #turns = createSessionTurns();
  #models;
  #branch;
  #scrub;
  #agent;
  #query;
  #title;
  #titled;
  #failed = false;
  #closing = false;
  #outbox;
  #prefillTrimmed;
  #turnCount = 0;
  #lastActivityAt;
  #lastTurnEndAt;
  /** @type {PermissionMode} */
  #mode;
  /** @type {string | null} */
  #sdkSessionId = null;
  /** @type {number | null} */
  #costUsd = null;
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
      onIgnored: (what) => log.debug(`session ${shortId(sessionId)} ignored ${what}`),
    });
    this.#outbox = createOutbox({
      runner: createShell({ env, cwd, scrub: this.#scrub }),
      append: (event) => this.#log.append(event),
      deliver: (uuid, content) => this.#deliver(uuid, content),
      claudeIdle: () =>
        !this.#closing && !this.#failed && !this.#turns.isBusy(this.broker.pendingCount()),
      onChange: () => this.#onChange(),
      onActivity: () => this.#touch(),
      trace: (title) => this.trace.add('tool', title, null),
      traceFailure: (title, err) => this.#traceFailure(title, err),
    });
    this.#now = now;
    this.#onChange = onChange;
    this.#quota = quota;
    this.#mode = permissionMode;
    this.#costUsd = costUsd;
    this.#title = title ?? NEW_SESSION_TITLE;
    this.#titled = title !== null;
    this.#started = resume;
    this.#prefillTrimmed = prefill?.trimmed ?? false;
    this.createdAt = now();
    this.#lastActivityAt = this.createdAt;
    this.#lastTurnEndAt = this.createdAt;
    this.#log = new EventLog({
      maxEvents: EVENT_LOG_MAX_EVENTS,
      maxBytes: EVENT_LOG_MAX_BYTES,
      now,
    });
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
      options: buildQueryOptions({
        sessionId,
        resume,
        cwd,
        env,
        config,
        permissionMode,
        effort,
        broker: this.broker,
        stderr: (data) => {
          this.trace.add('stderr', 'stderr', data.trimEnd());
          log.debug(`claude[${shortId(sessionId)}] ${this.#scrub(data.trimEnd())}`);
        },
      }),
    });
    this.#models = createSessionModels({
      query: this.#query,
      agent,
      cwd,
      env,
      wantedModel: model,
      effort,
      halted: () => this.#closing || this.#failed,
      traceFailure: (title, err) => this.#traceFailure(title, err),
      onChange: () => this.#onChange(),
      pickModel: (picked) => this.setModel(picked),
    });
    this.#branch = createSessionBranch({
      cwd,
      read: readBranch,
      closing: () => this.#closing,
      onChange: () => this.#onChange(),
    });
    this.mcp = createMcpPanel({ query: this.#query, secrets, now, openUrl });
    for (const event of prefill?.events ?? []) {
      this.#log.append(event);
    }
    if (resume) {
      this.#log.append({ type: 'notice', level: 'info', text: 'Resumed session' });
    }
    this.#models.start();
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
    void this.#branch.refresh();
    void this.#models.readStartModel();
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
      model: this.#models.model,
      effort: this.#models.effort,
      gitBranch: this.#branch.current,
      createdAt: this.createdAt,
      lastActivityAt: this.#lastActivityAt,
      lastTurnEndAt: this.#lastTurnEndAt,
      turns: this.#turnCount,
      pending: this.broker.pendingCount(),
      // The first message still waiting for an answer is the one the running turn works on
      queued:
        (this.#turns.active ? Math.max(0, this.#outbox.waitingCount - 1) : 0) +
        this.#outbox.heldCount,
      backgroundTasks: this.#tasks.length,
      attention: this.broker.oldestPending(),
      costUsd: this.#costUsd,
      context: this.#models.context,
      error: this.#error,
    };
  }

  /** @param {(data: ProgressData) => void} listener */
  onProgress(listener) {
    return this.#progressListeners.add(listener);
  }

  /** @param {() => void} listener */
  onGone(listener) {
    return this.#goneListeners.add(listener);
  }

  get tasks() {
    return this.#tasks;
  }

  /** @param {(tasks: BackgroundTask[]) => void} listener */
  onTasks(listener) {
    return this.#taskListeners.add(listener);
  }

  get models() {
    return this.#models.models;
  }

  /** @param {(models: ModelOption[]) => void} listener */
  onModels(listener) {
    return this.#models.onModels(listener);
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
    const claudeBusy = this.#turns.isBusy(this.broker.pendingCount());
    if (this.#failed || (!claudeBusy && !this.#outbox.running && this.#outbox.heldCount === 0)) {
      return;
    }
    let dropped = this.#outbox.cancelAll();
    /** @type {string[]} */
    let cancelled = [];
    if (claudeBusy) {
      this.#turns.requestInterrupt();
      this.broker.cancelAll();
      try {
        const receipt = await this.#query.interrupt({ cancelQueued: true });
        cancelled = receipt?.cancelled ?? [];
        dropped += cancelled.length;
      } catch (err) {
        this.#turns.interruptRefused();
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

  /** @param {string[]} cancelled */
  #settleCancelled(cancelled) {
    if (this.#turns.cancelAwaiting(cancelled, this.#failed || this.#closing)) {
      this.#outbox.forgetQueued();
      this.#outbox.drain();
    }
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
    const result = await this.#orReject('mode_rejected', 'permission mode', () =>
      this.#query.setPermissionMode(mode),
    );
    this.#mode = asPermissionMode(result?.mode) ?? mode;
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
    if (!this.#failed && this.#query.canRename) {
      await this.#query.rename(title, this.transcriptId);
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
      model: this.#models.liveModel(),
      effort: this.#models.effort,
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
    this.#models.assertOffered(model);
    await this.#orReject('model_rejected', 'model', () => this.#query.setModel(model));
    this.#models.modelSwitched(model);
    return model;
  }

  /**
   * @param {EffortLevel} effort
   * @returns {Promise<EffortLevel>}
   */
  async setEffort(effort) {
    this.assertLive();
    this.#models.assertEffortTaken(effort);
    await this.#orReject('effort_rejected', 'effort', () =>
      this.#query.applyFlagSettings({ effortLevel: effort }),
    );
    this.#models.effortSet(effort);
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
    this.#goneListeners.emit();
  }

  #status() {
    if (this.#failed) {
      return 'failed';
    }
    if (this.broker.pendingCount() > 0) {
      return 'awaiting';
    }
    if (this.#turns.active || this.#outbox.running) {
      return 'running';
    }
    return this.#tasks.length > 0 ? 'background' : 'idle';
  }

  /**
   * @param {string} uuid
   * @param {unknown} content
   */
  #deliver(uuid, content) {
    this.#turns.deliver(uuid);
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
    this.#taskListeners.emit(tasks);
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
          const reason = this.#scrub(errorMessage(err));
          log.warn(
            `session ${shortId(this.id)} could not handle a message: ${reason.slice(0, LOG_REASON_MAX_CHARS)}`,
          );
          this.#traceFailure('message handling failed', err);
        }
      }
      this.#fail('Claude Code exited unexpectedly');
    } catch (err) {
      if (this.#closing) {
        return;
      }
      const reason = this.#scrub(errorMessage(err));
      log.warn(`session ${shortId(this.id)} failed: ${reason.slice(0, LOG_REASON_MAX_CHARS)}`);
      this.trace.add('error', 'session failed', reason);
      this.#fail(reason);
    }
  }

  /** @param {Output} output */
  #apply(output) {
    switch (output.kind) {
      case 'event': {
        const turnEnd = output.event.type === 'turn_end';
        const interrupted = turnEnd && this.#turns.takeInterrupted();
        this.#log.append(
          interrupted ? { ...output.event, ok: false, subtype: 'interrupted' } : output.event,
        );
        if (turnEnd) {
          this.#touch();
          this.#lastTurnEndAt = this.#lastActivityAt;
        }
        break;
      }
      case 'progress':
        this.#progressListeners.emit(output.data);
        break;
      case 'tasks':
        this.#setTasks(output.tasks);
        break;
      case 'meta':
        this.#sdkSessionId = output.sdkSessionId ?? this.#sdkSessionId;
        this.#models.reported(output);
        this.#mode = asPermissionMode(output.permissionMode) ?? this.#mode;
        this.#onChange();
        this.#models.ensureLoaded();
        break;
      case 'turn':
        this.#turnCount += 1;
        this.#costUsd = output.costUsd ?? this.#costUsd;
        this.#turns.endTurn(output);
        this.#outbox.dropAnswered(output.queuedTurnCount);
        this.#onChange();
        void this.#models.measureContext();
        this.#refreshQuota();
        void this.#branch.refresh();
        // A result without a queued count leaves Claude Code idle as well
        this.#outbox.drain();
        break;
      case 'working':
        if (this.#turns.markWorking()) {
          this.#onChange();
        }
        break;
      case 'state': {
        const idle = this.#turns.reportState(output.state);
        if (idle) {
          this.#outbox.forgetQueued();
        }
        this.#onChange();
        if (idle) {
          this.#outbox.drain();
        }
        break;
      }
      case 'rate_limit':
        this.#refreshQuota();
        break;
    }
  }

  #refreshQuota() {
    this.#quota.refresh(() => this.#readUsage());
  }

  async #readUsage() {
    if (this.#closing || this.#failed) {
      return null;
    }
    try {
      return await this.#query.readUsage({ skipBehaviors: true });
    } catch (err) {
      this.#traceFailure('plan usage failed', err);
      return null;
    }
  }

  /**
   * @template T
   * @param {import('./errors.js').DomainErrorCode} code
   * @param {string} what
   * @param {() => Promise<T>} change
   * @returns {Promise<T>}
   */
  async #orReject(code, what, change) {
    try {
      return await change();
    } catch (err) {
      this.#traceFailure(`${what} change failed`, err);
      throw new DomainError(code, `Claude Code refused that ${what}`);
    }
  }

  /**
   * @param {string} title
   * @param {unknown} err
   */
  #traceFailure(title, err) {
    if (!this.#closing) {
      this.trace.add('error', title, errorMessage(err));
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
