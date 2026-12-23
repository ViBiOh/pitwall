import { spawn } from 'node:child_process';
import {
  EFFORT_LEVELS,
  MAX_MODELS,
  MAX_SKILLS,
  MODEL_TEXT_MAX_CHARS,
  PI_HARNESS,
  SKILL_TEXT_MAX_CHARS,
} from './constants.js';
import { errorMessage } from './errors.js';
import { createInputQueue } from './input-queue.js';
import { createMcpPanel } from './mcp.js';
import { dialogQuestion, dialogResponse } from './pi-dialogs.js';
import { createPiNormalizer } from './pi-normalize.js';
import { createPiRpc } from './pi-rpc.js';
import { createPiSessions } from './pi-sessions.js';
import { createPiTaskTracker } from './pi-tasks.js';
import { isRecord } from './record.js';
import { cleanText, isModelText, shortId } from './text.js';

/** @typedef {import('./harness.js').Harness} Harness */
/** @typedef {import('./normalize.js').Output} Output */
/** @typedef {import('../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../protocol.js').Skill} Skill */
/** @typedef {Record<string, unknown>} PiRecord */
/** @typedef {(command: string, args: string[], options: {cwd: string, env: Record<string, string | undefined>}) => import('./pi-rpc.js').PiChild} SpawnPi */

// pi manages its MCP servers itself, so the panel of a pi session lists none
const NO_MCP = {
  mcpServerStatus: async () => [],
  reconnectMcpServer: async () => {
    throw new Error('pi manages its own MCP servers');
  },
  toggleMcpServer: async () => {
    throw new Error('pi manages its own MCP servers');
  },
};

// The dialogs an extension opens wait for an answer
const DIALOGS = new Set(['select', 'confirm', 'input', 'editor']);
const NOTIFY_LEVELS = /** @type {const} */ ({ info: 'info', warning: 'warn', error: 'error' });
// pi runs its own /compact only in its terminal UI, so pitwall turns it into the RPC command
const COMPACT_RE = /^\/compact(?:\s+(.*))?$/s;

/** @param {unknown} value */
const textOf = (value) => (typeof value === 'string' ? value : '');

/**
 * The levels pi offers for a model; a model without reasoning takes none, so the page shows no
 * level for it.
 * @param {PiRecord} model
 * @returns {import('../protocol.js').EffortLevel[]}
 */
function levelsOf(model) {
  if (model.reasoning !== true) {
    return [];
  }
  const map = isRecord(model.thinkingLevelMap) ? model.thinkingLevelMap : {};
  return EFFORT_LEVELS.filter((level) => {
    if (map[level] === null) {
      return false;
    }
    return level !== 'xhigh' && level !== 'max' ? true : map[level] !== undefined;
  });
}

/**
 * @param {unknown} model a pi model object
 * @returns {string | null} provider/id, what set_model takes back
 */
function modelValue(model) {
  if (!isRecord(model) || model.provider === 'unknown') {
    return null;
  }
  const value = `${textOf(model.provider)}/${textOf(model.id)}`;
  return isModelText(value) ? value : null;
}

/**
 * @param {unknown} data the answer of get_available_models
 * @returns {ModelOption[]}
 */
function toModelOptions(data) {
  const models = isRecord(data) && Array.isArray(data.models) ? data.models : [];
  /** @type {Map<string, ModelOption>} */
  const options = new Map();
  for (const model of models.filter(isRecord)) {
    const value = modelValue(model);
    if (value === null || options.has(value)) {
      continue;
    }
    options.set(value, {
      value,
      resolved: null,
      name: cleanText(model.name, MODEL_TEXT_MAX_CHARS) || value,
      description: cleanText(model.provider, MODEL_TEXT_MAX_CHARS),
      efforts: levelsOf(model),
    });
    if (options.size === MAX_MODELS) {
      break;
    }
  }
  return [...options.values()];
}

/**
 * Commands pi brings itself are left out, like the built in commands of Claude Code.
 * @param {unknown} data the answer of get_commands
 * @returns {Skill[]}
 */
function toSkills(data) {
  const commands = isRecord(data) && Array.isArray(data.commands) ? data.commands : [];
  /** @type {Map<string, Skill>} */
  const skills = new Map();
  for (const command of commands.filter(isRecord)) {
    const name = cleanText(command.name, SKILL_TEXT_MAX_CHARS);
    const builtin = isRecord(command.sourceInfo) && command.sourceInfo.source === 'builtin';
    if (builtin || name === '' || skills.has(name)) {
      continue;
    }
    skills.set(name, {
      name,
      description: cleanText(command.description, SKILL_TEXT_MAX_CHARS),
      argumentHint: '',
    });
  }
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SKILLS);
}

/**
 * pi takes one text and a list of images per prompt, so the text blocks of a message are joined.
 * @param {unknown} content a string or a list of Messages API content blocks
 */
function toPrompt(content) {
  if (typeof content === 'string') {
    return { message: content };
  }
  const blocks = Array.isArray(content) ? content.filter(isRecord) : [];
  const message = blocks
    .filter((block) => block.type === 'text')
    .map((block) => textOf(block.text))
    .join('\n\n');
  const images = blocks
    .filter((block) => block.type === 'image' && isRecord(block.source))
    .map((block) => {
      const source = /** @type {PiRecord} */ (block.source);
      return { type: 'image', data: textOf(source.data), mimeType: textOf(source.media_type) };
    });
  return { message, ...(images.length > 0 && { images }) };
}

/**
 * @param {unknown} content a string or a list of Messages API content blocks
 * @returns {PiRecord | null} the compact command the message asks for, null for any other message
 */
function compactCommand(content) {
  const { message, images } = toPrompt(content);
  const match = images ? null : COMPACT_RE.exec(message.trim());
  if (!match) {
    return null;
  }
  const instructions = (match[1] ?? '').trim();
  return { type: 'compact', ...(instructions !== '' && { customInstructions: instructions }) };
}

/**
 * Runs each live session on its own pi process in RPC mode. pi keeps the session file under the
 * id of the session, so a restart opens the same file again.
 * @param {object} deps
 * @param {string} deps.piPath
 * @param {Record<string, string | undefined>} deps.env
 * @param {string[]} deps.secrets
 * @param {string} deps.home
 * @param {string} deps.stateDir
 * @param {() => number} deps.now
 * @param {import('./log.js').Logger} deps.log
 * @param {SpawnPi} [deps.spawnPi]
 * @returns {Harness}
 */
export function createPiHarness({
  piPath,
  env,
  secrets,
  home,
  stateDir,
  now,
  log: serverLog,
  spawnPi = (command, args, options) => spawn(command, args, { ...options, stdio: 'pipe' }),
}) {
  // The page asks for an image of a live message by the uuid pitwall gave it, which pi never sees,
  // so each one is tied to the time pi stamps on the message it saves
  /** @type {Map<string, number>} */
  const sentAt = new Map();
  return {
    info: {
      id: PI_HARNESS,
      label: 'pi',
      modes: false,
      fork: false,
      compact: true,
      resumeCommand: 'pi --session',
    },

    history: createPiSessions({
      env,
      home,
      stateDir,
      piPath,
      spawnPi,
      now,
      log: serverLog,
      sentAt,
    }),
    opensUnwritten: true,

    connect({ sessionId, cwd, broker, trace, scrub, log }) {
      const child = spawnPi(piPath, ['--mode', 'rpc', '--session-id', sessionId], { cwd, env });
      const rpc = createPiRpc({
        child,
        onStderr: (line) => {
          trace.add('stderr', 'stderr', line);
          log.debug(`pi[${shortId(sessionId)}] ${scrub(line)}`);
        },
      });
      const normalizer = createPiNormalizer({
        now,
        onIgnored: (what) => log.debug(`session ${shortId(sessionId)} ignored ${what}`),
      });
      /** @type {ReturnType<typeof createInputQueue<() => Output[]>>} */
      const reads = createInputQueue();
      // Sends pi queued behind its run, oldest first, which an interrupt drops
      /** @type {string[]} */
      let queuedSends = [];
      let running = false;
      let promptsInFlight = 0;
      let compacting = false;
      // pi refuses a prompt while it compacts, so pitwall keeps them until it is done
      /** @type {{uuid: string, content: unknown}[]} */
      let heldWhileCompacting = [];
      // Sends with images that pi has not echoed yet, oldest first
      /** @type {{uuid: string, text: string, images: number}[]} */
      let unechoed = [];
      /** @type {string[]} */
      const tied = [];
      const mcp = createMcpPanel({ query: NO_MCP, secrets, now });
      const tasks = createPiTaskTracker({ now });

      /** @param {string[]} uuids */
      const forgetSends = (uuids) => {
        unechoed = unechoed.filter((sent) => !uuids.includes(sent.uuid));
      };

      /**
       * pi may add hints after the text of a message whose images it resized, and an extension may
       * add messages of its own, so a send is found by its text and its number of images.
       * @param {PiRecord} message a user message pi accepted
       */
      function tieImages(message) {
        const blocks = Array.isArray(message.content) ? message.content.filter(isRecord) : [];
        const images = blocks.filter((block) => block.type === 'image').length;
        const text = blocks.find((block) => block.type === 'text')?.text;
        if (images === 0 || typeof text !== 'string' || typeof message.timestamp !== 'number') {
          return;
        }
        const index = unechoed.findIndex(
          (sent) =>
            sent.images === images && (text === sent.text || text.startsWith(`${sent.text}\n\n`)),
        );
        if (index !== -1) {
          const [sent] = unechoed.splice(index, 1);
          sentAt.set(sent.uuid, message.timestamp);
          tied.push(sent.uuid);
        }
      }

      /** @param {Output[]} outputs */
      const emit = (outputs) => {
        try {
          reads.push(() => outputs);
        } catch {
          // The session closed meanwhile
        }
      };

      /**
       * @param {string} title
       * @param {unknown} err
       */
      const failed = (title, err) => trace.add('error', title, errorMessage(err));

      /**
       * The card goes away when pi stops waiting, as pi answers a dialog with its default once
       * its timeout passes.
       * @param {PiRecord} request
       * @param {import('./pi-dialogs.js').DialogQuestion} dialog
       */
      function askUser(request, dialog) {
        const timeout =
          typeof request.timeout === 'number' && request.timeout > 0 ? request.timeout : 0;
        const expired = new AbortController();
        const timer = timeout > 0 ? setTimeout(() => expired.abort(), timeout) : null;
        timer?.unref();
        broker
          .ask({
            toolName: 'pi extension',
            title: 'A pi extension has a question',
            label: dialog.label,
            questions: dialog.questions,
            signal: expired.signal,
          })
          .then((answers) => {
            if (timer !== null) {
              clearTimeout(timer);
            }
            rpc.send({
              type: 'extension_ui_response',
              id: request.id,
              ...dialogResponse(request, dialog, answers),
            });
          });
      }

      /** @param {PiRecord} request */
      function answerExtension(request) {
        const method = textOf(request.method);
        if (DIALOGS.has(method)) {
          const dialog = dialogQuestion(request);
          if (dialog !== null) {
            askUser(request, dialog);
            return [];
          }
          rpc.send({ type: 'extension_ui_response', id: request.id, cancelled: true });
          const title = cleanText(request.title, MODEL_TEXT_MAX_CHARS);
          return [
            {
              kind: 'event',
              event: {
                type: 'notice',
                level: 'warn',
                text: `A pi extension asked "${title}", which pitwall cannot show: cancelled`,
              },
            },
          ];
        }
        if (method === 'setWidget') {
          const listed = tasks.apply(request);
          return listed === null ? [] : [{ kind: 'tasks', tasks: listed }];
        }
        if (method === 'notify') {
          const level =
            NOTIFY_LEVELS[/** @type {keyof typeof NOTIFY_LEVELS} */ (request.notifyType)];
          return [
            {
              kind: 'event',
              event: { type: 'notice', level: level ?? 'info', text: textOf(request.message) },
            },
          ];
        }
        return [];
      }

      /** @param {PiRecord} record */
      function read(record) {
        // Streamed text and widgets come many times a second and would flush the trace
        const frequent =
          record.type === 'message_update' ||
          (record.type === 'extension_ui_request' && record.method === 'setWidget');
        if (!frequent) {
          trace.add('sdk', textOf(record.type) || 'record', null);
        }
        if (record.type === 'extension_ui_request') {
          return /** @type {Output[]} */ (answerExtension(record));
        }
        return normalizer.push(record);
      }

      async function pump() {
        try {
          for await (const record of rpc.events) {
            // Tracked on arrival, as the answers to prompts are, not when the session reads it
            if (record.type === 'agent_start') {
              running = true;
            } else if (record.type === 'agent_settled') {
              running = false;
              queuedSends = [];
            } else if (
              record.type === 'message_end' &&
              isRecord(record.message) &&
              record.message.role === 'user'
            ) {
              tieImages(record.message);
            }
            reads.push(() => read(record));
          }
          reads.close();
        } catch (err) {
          reads.fail(err);
        }
      }

      async function start() {
        // Asked at once, before any prompt is written, so the cost holds no message sent meanwhile
        const asked = Promise.all([
          rpc.request({ type: 'get_state' }),
          rpc.request({ type: 'get_session_stats' }),
        ]);
        try {
          const [state, stats] = /** @type {PiRecord[]} */ (await asked);
          normalizer.startCost(typeof stats.cost === 'number' ? stats.cost : 0);
          // The model comes from startModel, which a model restored meanwhile wins over
          emit([{ kind: 'meta', effort: textOf(state.thinkingLevel) }]);
        } catch (err) {
          failed('pi start failed', err);
        }
      }

      /**
       * @param {string} uuid
       * @param {unknown} content
       */
      function sendPrompt(uuid, content) {
        const prompt = toPrompt(content);
        if (prompt.images) {
          unechoed.push({ uuid, text: prompt.message, images: prompt.images.length });
        }
        promptsInFlight += 1;
        rpc
          .request({ type: 'prompt', ...prompt, streamingBehavior: 'followUp' })
          .then(
            (data) => {
              const disposition = isRecord(data) ? data.disposition : null;
              if (disposition === 'queued') {
                queuedSends.push(uuid);
              } else if (disposition === 'handled') {
                forgetSends([uuid]);
                // A command an extension handled starts no run, so no settle will come
                if (!running) {
                  emit([{ kind: 'state', state: 'idle' }]);
                }
              }
            },
            (err) => {
              forgetSends([uuid]);
              failed('prompt refused', err);
              emit([
                {
                  kind: 'event',
                  event: {
                    type: 'notice',
                    level: 'error',
                    text: `pi refused the message: ${errorMessage(err)}`,
                  },
                },
                ...(running ? [] : [/** @type {Output} */ ({ kind: 'state', state: 'idle' })]),
              ]);
            },
          )
          .finally(() => {
            promptsInFlight -= 1;
          });
      }

      /**
       * pi aborts its run to compact, so a compaction asked for during a run is refused rather
       * than cutting the run short. A failed compaction is reported by its compaction_end.
       * @param {PiRecord} command
       */
      function compact(command) {
        if (running || promptsInFlight > 0) {
          emit([
            {
              kind: 'event',
              event: {
                type: 'notice',
                level: 'warn',
                text: 'pi compacts only between runs: send /compact again once this run ends',
              },
            },
          ]);
          return;
        }
        compacting = true;
        rpc
          .request(command)
          .catch((err) => failed('compact failed', err))
          .finally(() => {
            compacting = false;
            const held = heldWhileCompacting;
            heldWhileCompacting = [];
            if (held.length === 0) {
              emit([{ kind: 'state', state: 'idle' }]);
            }
            for (const { uuid, content } of held) {
              sendPrompt(uuid, content);
            }
          });
      }

      void pump();
      void start();

      return {
        messages: reads.iterable,

        deliver(uuid, content) {
          if (compacting) {
            heldWhileCompacting.push({ uuid, content });
            return;
          }
          const command = compactCommand(content);
          if (command) {
            compact(command);
          } else {
            sendPrompt(uuid, content);
          }
        },

        // pi runs what it queued once aborted, so the queue goes first
        async interrupt() {
          /** @type {string[]} */
          let dropped = heldWhileCompacting.map(({ uuid }) => uuid);
          heldWhileCompacting = [];
          try {
            const cleared = /** @type {PiRecord} */ (await rpc.request({ type: 'clear_queue' }));
            const count =
              (Array.isArray(cleared.steering) ? cleared.steering.length : 0) +
              (Array.isArray(cleared.followUp) ? cleared.followUp.length : 0);
            dropped = [...dropped, ...(count === 0 ? [] : queuedSends.slice(-count))];
            queuedSends = [];
            forgetSends(dropped);
          } catch (err) {
            // The run is still stopped; what stays queued runs after it, as sent
            failed('clear_queue refused', err);
          }
          await rpc.request({ type: 'abort' });
          return dropped;
        },

        // Only a run that pi-subagents listed is stopped, so its command is there to take this
        async stopTask(taskId) {
          const data = await rpc.request({ type: 'prompt', message: `/subagents-stop ${taskId}` });
          if (!isRecord(data) || data.disposition !== 'handled') {
            throw new Error('pi-subagents did not take the stop command');
          }
        },

        setMode: async () => {
          throw new Error('pi has no permission modes');
        },

        async setModel(model) {
          const slash = model.indexOf('/');
          await rpc.request({
            type: 'set_model',
            provider: model.slice(0, slash),
            modelId: model.slice(slash + 1),
          });
        },

        async setEffort(level) {
          await rpc.request({ type: 'set_thinking_level', level });
        },

        models: async () => toModelOptions(await rpc.request({ type: 'get_available_models' })),

        async contextUsage() {
          const [stats, state] = await Promise.all([
            rpc.request({ type: 'get_session_stats' }),
            rpc.request({ type: 'get_state' }),
          ]);
          const usage = isRecord(stats) && isRecord(stats.contextUsage) ? stats.contextUsage : {};
          const { tokens, contextWindow, percent } = usage;
          if (
            typeof tokens !== 'number' ||
            typeof contextWindow !== 'number' ||
            typeof percent !== 'number'
          ) {
            return null;
          }
          return {
            percentage: Math.round(percent),
            totalTokens: tokens,
            maxTokens: contextWindow,
            autoCompact: !isRecord(state) || state.autoCompactionEnabled !== false,
          };
        },

        async startModel() {
          const state = await rpc.request({ type: 'get_state' });
          return isRecord(state) ? modelValue(state.model) : null;
        },

        skills: async () => toSkills(await rpc.request({ type: 'get_commands' })),

        canRename: true,

        async rename(title) {
          await rpc.request({ type: 'set_session_name', name: title });
        },

        readUsage: async () => null,

        mcp,

        close() {
          rpc.close();
          mcp.close();
          for (const uuid of tied) {
            sentAt.delete(uuid);
          }
        },
      };
    },
  };
}
