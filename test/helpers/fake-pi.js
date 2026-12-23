import { EventEmitter } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

/** @typedef {Record<string, any>} PiRecord */
/** @typedef {ReturnType<typeof createFakePiProcess>} FakePiProcess */
/** @typedef {PiRecord | Error | ((command: PiRecord) => PiRecord | Error | undefined) | undefined} Answer  data of the response, an Error for a failed one */

export const PI_MODELS = [
  { provider: 'anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4', reasoning: true },
  {
    provider: 'openai',
    id: 'gpt-5',
    name: 'GPT-5',
    reasoning: true,
    thinkingLevelMap: { minimal: null, xhigh: 'xhigh' },
  },
  { provider: 'ollama', id: 'llama3', name: 'Llama 3', reasoning: false },
];

/** @returns {Record<string, Answer>} */
const defaultAnswers = () => ({
  get_state: { model: PI_MODELS[0], thinkingLevel: 'medium', isStreaming: false },
  get_session_stats: {
    cost: 0,
    contextUsage: { tokens: 24_800, contextWindow: 200_000, percent: 12.4 },
  },
  get_available_models: { models: PI_MODELS },
  get_commands: {
    commands: [
      {
        name: 'fix-tests',
        description: 'Fix failing tests',
        source: 'prompt',
        sourceInfo: { source: 'local' },
      },
      {
        name: 'llama',
        description: 'Manage llama.cpp models',
        source: 'extension',
        sourceInfo: { source: 'builtin', path: 'builtin:llama.cpp' },
      },
    ],
  },
  prompt: { disposition: 'started' },
  clear_queue: { steering: [], followUp: [] },
});

/**
 * The pipes and the kill of a child process, which the test drives from its end.
 * @param {{onKill?: (signal: string | undefined) => void}} [options]
 */
export function createFakeChild({ onKill = () => {} } = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  /** @type {(string | null)[]} */
  const kills = [];
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    /** @param {string} [signal] */
    kill(signal) {
      kills.push(signal ?? null);
      onKill(signal);
      return true;
    },
  });
  return { child, stdin, stdout, stderr, kills };
}

/**
 * One fake pi process in RPC mode: it answers commands from `answers` and emits what a test
 * gives to `emit`.
 * @param {{command: string, args: string[], options: {cwd: string, env: Record<string, string | undefined>}}} spawned
 */
function createFakePiProcess({ command, args, options }) {
  /** @type {PiRecord[]} */
  const commands = [];
  /** @type {Array<() => void>} */
  const waiters = [];
  let exited = false;
  let buffer = '';
  const { child, stdin, stdout, stderr, kills } = createFakeChild({
    onKill: (signal) => exit(null, signal ?? 'SIGTERM'),
  });

  /** @param {PiRecord[]} records */
  function emit(...records) {
    for (const record of records) {
      stdout.write(`${JSON.stringify(record)}\n`);
    }
  }

  /**
   * @param {number | null} code
   * @param {string | null} signal
   */
  function exit(code, signal) {
    if (exited) {
      return;
    }
    exited = true;
    stdout.end();
    stderr.end();
    setImmediate(() => child.emit('close', code, signal));
  }

  /** @param {PiRecord} received */
  function respond(received) {
    if (received.type === 'extension_ui_response') {
      return;
    }
    const answer = fake.answers[received.type];
    const data = typeof answer === 'function' ? answer(received) : answer;
    if (data === 'hold') {
      return;
    }
    emit(
      data instanceof Error
        ? {
            id: received.id,
            type: 'response',
            command: received.type,
            success: false,
            error: data.message,
          }
        : { id: received.id, type: 'response', command: received.type, success: true, data },
    );
  }

  stdin.setEncoding('utf8');
  stdin.on('data', (/** @type {string} */ chunk) => {
    const lines = (buffer + chunk).split('\n');
    buffer = /** @type {string} */ (lines.pop());
    for (const line of lines) {
      const received = JSON.parse(line);
      commands.push(received);
      waiters.splice(0).forEach((wake) => wake());
      respond(received);
    }
  });
  stdin.on('end', () => exit(0, null));

  const fake = {
    child,
    command,
    args,
    options,
    commands,
    kills,
    /** @type {Record<string, Answer | 'hold'>} answers by command type; 'hold' never answers */
    answers: defaultAnswers(),
    emit,
    exit,
    /** @param {string} line */
    writeStderr: (line) => stderr.write(`${line}\n`),
    /** @param {string} type */
    sent: (type) => commands.filter((received) => received.type === type),
    /**
     * @param {string} type
     * @returns {Promise<PiRecord>} the first command of that type, once it came
     */
    async nextCommand(type) {
      for (;;) {
        const found = commands.find((received) => received.type === type);
        if (found) {
          return found;
        }
        await new Promise((resolve) => waiters.push(() => resolve(undefined)));
      }
    },
  };
  return fake;
}

/**
 * A spawn function for createPiHarness, the fake processes it started, oldest first, and answers
 * that every process started afterwards gives instead of the default ones.
 */
export function createFakePi() {
  /** @type {FakePiProcess[]} */
  const processes = [];
  /** @type {Record<string, Answer | 'hold'>} */
  const answers = {};
  /** @type {import('../../src/server/pi-harness.js').SpawnPi} */
  const spawnPi = (command, args, options) => {
    const proc = createFakePiProcess({ command, args, options });
    Object.assign(proc.answers, answers);
    processes.push(proc);
    return /** @type {any} */ (proc.child);
  };
  return { spawnPi, processes, answers };
}

/** @param {string} home */
export const piSessionsDir = (home) => join(home, '.pi', 'agent', 'sessions');

/** @param {number} index */
const entryId = (index) => index.toString(16).padStart(8, '0');

/**
 * Writes a session file laid out as pi writes it. Entries are chained by parentId in file order,
 * unless they carry their own id and parentId.
 * @param {string} sessionsDir
 * @param {{id: string, cwd: string, timestamp?: string, entries?: PiRecord[]}} session
 * @returns {Promise<string>} the path of the file
 */
export async function writePiSession(
  sessionsDir,
  { id, cwd, timestamp = '2026-01-02T03:04:05.000Z', entries = [] },
) {
  const dir = join(sessionsDir, `--${cwd.slice(1).replaceAll('/', '-')}--`);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${timestamp.replaceAll(/[:.]/g, '-')}_${id}.jsonl`);
  const lines = [
    { type: 'session', version: 3, id, timestamp, cwd },
    ...entries.map((entry, i) => ({
      type: 'message',
      id: entryId(i + 1),
      parentId: i === 0 ? null : entryId(i),
      timestamp,
      ...entry,
    })),
  ];
  await writeFile(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  return path;
}
