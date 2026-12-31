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
import { createListeners } from './listeners.js';
import { createOutbox } from './outbox.js';
import { createPermissionBroker } from './permission-broker.js';
import { createScrubber } from './scrub.js';
import { createSessionBranch } from './session-branch.js';
import { createSessionModels } from './session-models.js';
import { createSessionTurns } from './session-turns.js';
import { cleanText, clipText, shortId } from './text.js';
import { createTrace } from './trace.js';

/** @typedef {import('./harness.js').Harness} Harness */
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

export class LiveSession {
  #events;
  #logger;
  #now;
  #onChange;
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
  #harness;
  #connection;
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
   * @param {Harness} deps.harness
   * @param {string} deps.cwd
   * @param {Record<string, string | undefined>} deps.env
   * @param {string[]} deps.secrets never shown in the trace
   * @param {Logger} deps.log
   * @param {() => number} deps.now
   * @param {() => void} deps.onChange
   * @param {Pick<import('./quota.js').Quota, 'refresh'>} deps.quota the plan limits of the account, which every session reads
   * @param {PermissionMode} deps.permissionMode
   * @param {boolean} deps.resume
   * @param {(cwd: string) => Promise<string | null>} deps.readBranch
   * @param {import('./shell.js').CreateShellRunner} deps.createShell
   * @param {string | null} deps.title
   * @param {{events: SessionEvent[], trimmed: boolean} | null} deps.prefill
   * @param {string | null} deps.prompt
   * @param {Attachment[]} deps.attachments
   * @param {boolean} [deps.shell] the prompt is a `!` command
   * @param {string | null} [deps.model] picked once the agent offers it, as after a restart
   * @param {EffortLevel} deps.effort
   * @param {number | null} [deps.costUsd] spent before a restart, shown until the first result: a resumed agent carries on from the total its transcript saved
   */
  constructor({
    sessionId,
    harness,
    cwd,
    env,
    secrets,
    log,
    now,
    onChange,
    quota,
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
    this.#harness = harness;
    this.#scrub = createScrubber(secrets);
    this.trace = createTrace({ now, scrub: this.#scrub });
    this.#outbox = createOutbox({
      runner: createShell({ env, cwd, scrub: this.#scrub }),
      append: (event) => this.#events.append(event),
      deliver: (uuid, content) => this.#deliver(uuid, content),
      agentIdle: () =>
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
    this.#logger = log;
    this.#events = new EventLog({
      maxEvents: EVENT_LOG_MAX_EVENTS,
      maxBytes: EVENT_LOG_MAX_BYTES,
      now,
    });
    this.broker = createPermissionBroker({
      emit: (event) => this.#events.append(event),
      onChange: () => {
        this.#touch();
        // A command held back by a request waits for its answer
        this.#outbox.drain();
      },
      trace: (title, detail) => this.trace.add('tool', title, detail),
      now,
    });
    this.#connection = harness.connect({
      sessionId,
      resume,
      cwd,
      permissionMode,
      effort,
      broker: this.broker,
      trace: this.trace,
      scrub: this.#scrub,
      log,
    });
    this.#models = createSessionModels({
      source: this.#connection,
      label: harness.info.label,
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
    this.mcp = this.#connection.mcp;
    for (const event of prefill?.events ?? []) {
      this.#events.append(event);
    }
    if (resume) {
      this.#events.append({ type: 'notice', level: 'info', text: 'Resumed session' });
    }
    this.#models.start();
    this.#refreshQuota();
    try {
      if (prompt || attachments.length > 0) {
        this.send(prompt ?? '', attachments, { shell });
      }
    } catch (err) {
      // The manager never gets this object, so nobody else could close the agent
      this.close();
      throw err;
    }
    void this.#pump();
    void this.#branch.refresh();
    void this.#models.readStartModel();
  }

  get log() {
    return this.#events;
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

  /** @returns {string} the id of the harness the session runs on */
  get harness() {
    return this.#harness.info.id;
  }

  /** @returns {string} the id of the transcript file the agent writes */
  get transcriptId() {
    return this.#sdkSessionId ?? this.id;
  }

  get trimmed() {
    return this.#events.evictedThrough > 0 || this.#prefillTrimmed;
  }

  /** @returns {SessionSummary} */
  summary() {
    return {
      id: this.id,
      sdkSessionId: this.#sdkSessionId,
      harness: this.harness,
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
      queued: this.#outbox.queuedCount(this.#turns.active),
      waiting: this.#outbox
        .waitingMessages()
        .map(({ uuid, held }) => ({ uuid, canSendNow: !held && this.#connection.canSendNow })),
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
   * its output, which goes to the agent as one message once the command ends.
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
      const title = cleanText(shell ? `!${text}` : text, TITLE_MAX_CHARS);
      if (title !== '') {
        this.#title = title;
        this.#titled = true;
      }
    }
    if (shell) {
      this.#events.append({ type: 'shell', uuid, command: text });
      this.#outbox.holdShell(uuid, text);
    } else {
      this.#events.append({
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
   * holds nor what the agent has queued. The agent is asked to stop only when it works: an
   * interrupt it never needed would label a later, unrelated failure as interrupted.
   */
  async interrupt() {
    const agentBusy = this.#turns.isBusy(this.broker.pendingCount());
    if (this.#failed || (!agentBusy && !this.#outbox.running && this.#outbox.heldCount === 0)) {
      return;
    }
    let dropped = this.#outbox.cancelAll();
    /** @type {string[]} */
    let cancelled = [];
    if (agentBusy) {
      this.#turns.requestInterrupt();
      this.broker.cancelAll();
      try {
        cancelled = await this.#connection.interrupt();
        dropped += cancelled.length;
      } catch (err) {
        this.#turns.interruptRefused();
        this.#onChange();
        throw err;
      }
    }
    const plural = dropped === 1 ? '' : 's';
    this.#events.append({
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
   * Makes the running turn give way to a queued message. One that the agent has already read, or
   * that waits behind a `!` command, is left alone: the first needs nothing, the second its turn.
   * @param {string} uuid
   */
  async sendNow(uuid) {
    this.assertLive();
    if (this.#outbox.wantNow(uuid)) {
      await this.#askNow(uuid);
    }
  }

  /** @param {string} uuid a message the agent reported as queued */
  async #askNow(uuid) {
    if (this.#connection.canSendNow) {
      await this.#connection.sendNow?.(uuid);
    }
  }

  /**
   * The agent reports the task as stopped, which takes it off the list.
   * @param {string} taskId
   */
  async stopTask(taskId) {
    this.assertLive();
    if (!this.#tasks.some((task) => task.taskId === taskId)) {
      throw new DomainError('not_found', 'No such background task');
    }
    await this.#connection.stopTask(taskId);
  }

  /**
   * @param {PermissionMode} mode
   * @returns {Promise<PermissionMode>}
   */
  async setMode(mode) {
    this.assertLive();
    if (!this.#harness.info.modes) {
      throw new DomainError('mode_rejected', `${this.#harness.info.label} has no permission modes`);
    }
    const reported = await this.#orReject('mode_rejected', 'permission mode', async () =>
      this.#connection.setMode?.(mode),
    );
    this.#mode = asPermissionMode(reported) ?? mode;
    // An approval was given for the previous mode
    this.broker.forgetApprovals();
    this.#onChange();
    return this.#mode;
  }

  /**
   * A running agent holds the title in memory, so it is told directly; the transcript file is
   * renamed only when no running agent can take the request.
   * @param {string} title
   */
  async rename(title) {
    // A failed session is renamed in its transcript, which is why it is not refused as by assertLive
    this.#assertOpen();
    if (!this.#failed && this.#connection.canRename) {
      await this.#connection.rename(title, this.transcriptId);
    } else {
      await this.#harness.history.rename(this.transcriptId, title, this.cwd);
    }
    this.#title = title;
    this.#titled = true;
    this.#onChange();
  }

  /** @returns {import('./live-list.js').LiveEntry} */
  liveEntry() {
    return {
      id: this.transcriptId,
      harness: this.harness,
      cwd: this.cwd,
      title: this.#title,
      permissionMode: this.#mode,
      model: this.#models.liveModel(),
      effort: this.#models.effort,
      costUsd: this.#costUsd,
    };
  }

  /** @returns {Promise<Skill[]>} */
  async skills() {
    this.assertLive();
    return this.#connection.skills();
  }

  /**
   * @param {string} model a value of the models the agent offers
   * @returns {Promise<string>}
   */
  async setModel(model) {
    this.assertLive();
    this.#models.assertOffered(model);
    await this.#orReject('model_rejected', 'model', () => this.#connection.setModel(model));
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
    await this.#orReject('effort_rejected', 'effort', () => this.#connection.setEffort(effort));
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
    this.#connection.close();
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
    this.#connection.deliver(uuid, content);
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

  async #pump() {
    try {
      for await (const read of this.#connection.messages) {
        try {
          for (const output of read()) {
            this.#apply(output);
          }
        } catch (err) {
          this.#warn('could not handle a message', err);
          this.#traceFailure('message handling failed', err);
        }
      }
      this.#fail(`${this.#harness.info.label} exited unexpectedly`);
    } catch (err) {
      if (this.#closing) {
        return;
      }
      const reason = this.#warn('failed', err);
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
        this.#events.append(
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
        // A result without a queued count leaves the agent idle as well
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
      case 'delivery':
        if (this.#outbox.reported(output.uuid, output.queued)) {
          this.#askNow(output.uuid).catch((err) => this.#traceFailure('send now failed', err));
        }
        this.#onChange();
        break;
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
      return await this.#connection.readUsage();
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
      throw new DomainError(code, `${this.#harness.info.label} refused that ${what}`);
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

  /**
   * @param {string} what
   * @param {unknown} err
   * @returns {string} the scrubbed reason
   */
  #warn(what, err) {
    const reason = this.#scrub(errorMessage(err));
    this.#logger.warn(
      `session ${shortId(this.id)} ${what}: ${clipText(reason, LOG_REASON_MAX_CHARS)}`,
    );
    return reason;
  }

  /** @param {string} message */
  #fail(message) {
    if (this.#closing || this.#failed) {
      return;
    }
    this.#failed = true;
    this.#error = message;
    this.#outbox.fail();
    this.#events.append({ type: 'notice', level: 'error', text: message });
    this.broker.cancelAll();
    this.#connection.close();
    if (this.#tasks.length > 0) {
      this.#setTasks([]);
    }
    this.#onChange();
  }
}
