import { spawn } from 'node:child_process';
import {
  EFFORT_LEVELS,
  MAX_MODELS,
  MAX_SKILLS,
  MODEL_TEXT_MAX_CHARS,
  PI_HARNESS,
  SKILL_TEXT_MAX_CHARS,
  TIMER_MAX_MS,
} from './constants.js';
import { errorMessage } from './errors.js';
import { describeHarness } from './harness.js';
import { createInputQueue } from './input-queue.js';
import { createMcpPanel } from './mcp.js';
import { dialogQuestion, dialogResponse } from './pi-dialogs.js';
import { createPiMcp } from './pi-mcp.js';
import { createPiNormalizer, notice } from './pi-normalize.js';
import { createPiPrompts } from './pi-prompts.js';
import { createPiRpc } from './pi-rpc.js';
import { createPiSessions } from './pi-sessions.js';
import { createPiTaskTracker } from './pi-tasks.js';
import { isRecord, recordsOf, textOf } from './record.js';
import { cleanText, isModelText, shortId } from './text.js';

/** @typedef {import('./harness.js').Harness} Harness */
/** @typedef {import('./normalize.js').Output} Output */
/** @typedef {import('../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../protocol.js').Skill} Skill */
/** @typedef {import('./pi-rpc.js').PiRecord} PiRecord */
/** @typedef {(command: string, args: string[], options: {cwd: string, env: Record<string, string | undefined>}) => import('./pi-rpc.js').PiChild} SpawnPi */

// The dialogs an extension opens wait for an answer
const DIALOGS = new Set(['select', 'confirm', 'input', 'editor']);
/** @type {Map<unknown, 'info' | 'warn' | 'error'>} */
const NOTIFY_LEVELS = new Map([
  ['info', 'info'],
  ['warning', 'warn'],
  ['error', 'error'],
]);

/** @param {unknown} value */
const recordOrEmpty = (value) => (isRecord(value) ? value : {});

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
  const models = isRecord(data) ? recordsOf(data.models) : [];
  /** @type {Map<string, ModelOption>} */
  const options = new Map();
  for (const model of models) {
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
 * pi lists only the commands a prompt runs, its terminal UI keeping its own.
 * @param {unknown} data the answer of get_commands
 * @returns {Skill[]}
 */
function toSkills(data) {
  const commands = isRecord(data) ? recordsOf(data.commands) : [];
  /** @type {Map<string, Skill>} */
  const skills = new Map();
  for (const command of commands) {
    const name = cleanText(command.name, SKILL_TEXT_MAX_CHARS);
    if (name === '' || skills.has(name)) {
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
  const history = createPiSessions({
    env,
    home,
    stateDir,
    piPath,
    spawnPi,
    log: serverLog,
    sentAt,
  });
  const info = describeHarness(
    {
      id: PI_HARNESS,
      label: 'pi',
      modes: false,
      compact: true,
      mcpToggle: false,
      resumeCommand: 'pi --session',
    },
    history,
  );
  return {
    info,
    history,
    opensUnwritten: true,

    connect({ sessionId, cwd, broker, trace, scrub, log }) {
      const child = spawnPi(piPath, ['--mode', 'rpc', '--session-id', sessionId], { cwd, env });
      const rpc = createPiRpc({
        child,
        onStderr: (line) => {
          trace.add('stderr', 'stderr', line);
          log.debug(`pi[${shortId(sessionId)}] ${scrub(line)}`);
        },
        // What the MCP panel asked pi for is neither in the transcript nor in the trace
        claim: (record) => piMcp.claim(record),
      });
      const normalizer = createPiNormalizer({
        now,
        onIgnored: (what) => log.debug(`session ${shortId(sessionId)} ignored ${what}`),
      });
      /** @type {ReturnType<typeof createInputQueue<() => Output[]>>} */
      const reads = createInputQueue();
      const piMcp = createPiMcp({
        request: rpc.request,
        runCommand: rpc.runCommand,
        send: rpc.send,
      });
      const mcp = createMcpPanel({
        query: piMcp.query,
        secrets,
        now,
        label: info.label,
        canToggle: info.mcpToggle,
      });
      const tasks = createPiTaskTracker({ now });
      /** @type {Promise<unknown> | null} */
      let initialState = null;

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

      const prompts = createPiPrompts({ request: rpc.request, emit, failed, sentAt });

      // The state at start, which the level and the model are both read from
      const readInitialState = () => {
        initialState ??= rpc.request({ type: 'get_state' });
        return initialState;
      };

      /**
       * The card goes away when pi stops waiting, as pi answers a dialog with its default once
       * its timeout passes.
       * @param {PiRecord} request
       * @param {import('./pi-dialogs.js').DialogQuestion} dialog
       */
      function askUser(request, dialog) {
        const timeout =
          typeof request.timeout === 'number' && request.timeout > 0
            ? Math.min(Math.ceil(request.timeout), TIMER_MAX_MS)
            : null;
        broker
          .ask({
            toolName: 'pi extension',
            title: 'A pi extension has a question',
            label: dialog.label,
            questions: dialog.questions,
            signal: timeout === null ? undefined : AbortSignal.timeout(timeout),
          })
          .catch(() => null)
          .then((answers) => {
            rpc.send({
              type: 'extension_ui_response',
              id: request.id,
              ...dialogResponse(request, dialog, answers),
            });
          });
      }

      /**
       * @param {PiRecord} request an extension_ui_request
       * @returns {Output[]}
       */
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
            notice('warn', `A pi extension asked "${title}", which pitwall cannot show: cancelled`),
          ];
        }
        if (method === 'setWidget') {
          const listed = tasks.apply(request);
          return listed === null ? [] : [{ kind: 'tasks', tasks: listed }];
        }
        if (method === 'notify') {
          return [notice(NOTIFY_LEVELS.get(request.notifyType) ?? 'info', textOf(request.message))];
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
          return answerExtension(record);
        }
        return normalizer.push(record);
      }

      async function pump() {
        try {
          for await (const record of rpc.events) {
            prompts.observe(record);
            reads.push(() => read(record));
          }
          reads.close();
        } catch (err) {
          reads.fail(err);
        }
      }

      async function start() {
        // Asked at once, before any prompt is written, so the cost holds no message sent meanwhile
        const asked = Promise.all([readInitialState(), rpc.request({ type: 'get_session_stats' })]);
        try {
          const [state, stats] = await asked;
          const { cost } = recordOrEmpty(stats);
          normalizer.startCost(typeof cost === 'number' ? cost : 0);
          // The model comes from startModel, which a model restored meanwhile wins over
          emit([{ kind: 'meta', effort: textOf(recordOrEmpty(state).thinkingLevel) }]);
        } catch (err) {
          failed('pi start failed', err);
        }
      }

      void pump();
      void start();

      return {
        messages: reads.iterable,

        deliver: prompts.deliver,

        interrupt: prompts.interrupt,

        canSendNow: false,

        // Only a run that pi-subagents listed is stopped, so its command is there to take this
        stopTask: (taskId) => rpc.runCommand(`/subagents-stop ${taskId}`),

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
          const { tokens, contextWindow, percent } = recordOrEmpty(
            recordOrEmpty(stats).contextUsage,
          );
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
            autoCompact: recordOrEmpty(state).autoCompactionEnabled !== false,
          };
        },

        async startModel() {
          return modelValue(recordOrEmpty(await readInitialState()).model);
        },

        skills: async () => toSkills(await rpc.request({ type: 'get_commands' })),

        canRename: true,

        async rename(title) {
          await rpc.request({ type: 'set_session_name', name: title });
        },

        readUsage: async () => null,

        mcp,

        close() {
          piMcp.close();
          rpc.close();
          mcp.close();
          prompts.release();
        },
      };
    },
  };
}
