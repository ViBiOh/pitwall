import { randomUUID } from 'node:crypto';
import { createInputQueue } from '../../src/server/input-queue.js';
import { planUsage } from './sdk-fixtures.js';

/** @typedef {import('../../src/server/sdk.js').Agent} Agent */

/**
 * @typedef {object} FakeQuery
 * @property {Record<string, any>} options
 * @property {() => Promise<any>} nextUserMessage
 * @property {(...messages: object[]) => void} emit
 * @property {() => void} finish
 * @property {(err: Error) => void} fail
 * @property {(toolName: string, input: Record<string, unknown>, extra?: object) => Promise<any>} ask
 * @property {() => void} abortAsk
 * @property {(request: object) => Promise<any>} elicit
 * @property {(event: string, input: object, toolUseId?: string) => Promise<any[]>} runHook
 * @property {{interrupt: number, setPermissionMode: string[], setModel: string[], applyFlagSettings: Record<string, unknown>[], supportedModels: number, supportedCommands: number, rename: {title: string, sessionId: string | undefined}[], contextUsage: number, usage: ({skipBehaviors?: boolean} | undefined)[], stopTask: string[], sendNow: string[], close: number}} calls
 * @property {string | Error | undefined} modeResult
 * @property {any[] | Error} models what supportedModels answers
 * @property {Error | undefined} modelError
 * @property {Error | undefined} settingsError makes applyFlagSettings reject
 * @property {any[] | Error} commands what supportedCommands answers
 * @property {Record<string, any> | Error} contextUsage what getContextUsage answers
 * @property {Record<string, any> | Error} usage what readUsage answers
 * @property {boolean} canRename false makes session.js rename the transcript instead, as a Claude Code without the control request
 * @property {Error | undefined} interruptError
 * @property {Error | undefined} stopTaskError
 * @property {boolean} canSendNow false acts as an SDK without the send now request
 * @property {Error | undefined} sendNowError
 * @property {{cancelQueued?: boolean}[]} interruptOptions what each interrupt was asked
 * @property {{still_queued: string[], cancelled?: string[]} | undefined} interruptReceipt what interrupt answers
 */

/** @typedef {ReturnType<typeof createFakeQuery>} FakeQueryHandle */
/** @typedef {ReturnType<typeof createFakeAgent>} FakeAgent */
/** @typedef {Parameters<typeof createFakeAgent>[0]} FakeAgentOptions */

/**
 * What the fake Claude Code answers for the MCP control requests, and what it was asked.
 * @typedef {object} FakeMcp
 * @property {Record<string, any>[]} servers what mcpServerStatus returns
 * @property {{status: number, reconnect: string[], toggle: {name: string, enabled: boolean}[], authenticate: string[], callback: {name: string, url: string}[], clearAuth: string[]}} calls
 * @property {Error | undefined} statusError
 * @property {Error | undefined} reconnectError
 * @property {(() => Promise<void>) | undefined} reconnectGate when set, a reconnect waits for it
 * @property {Record<string, any> | Error} authenticateResult
 * @property {Error | undefined} callbackError
 * @property {boolean} authControls false leaves out the two sign in control requests, as an older SDK does
 * @property {boolean} clearAuthControl false leaves out the sign out control request
 * @property {Error | undefined} clearAuthError
 */

/** @returns {FakeMcp} */
const createFakeMcp = () => ({
  servers: [],
  calls: { status: 0, reconnect: [], toggle: [], authenticate: [], callback: [], clearAuth: [] },
  statusError: undefined,
  reconnectError: undefined,
  reconnectGate: undefined,
  authenticateResult: {
    authUrl:
      'https://auth.example.com/authorize?client_id=abc&state=flow-state&redirect_uri=http%3A%2F%2Flocalhost%3A51234%2Fcallback',
    requiresUserAction: true,
    callbackExpected: true,
    state: 'flow-state',
    callbackPort: 51234,
  },
  callbackError: undefined,
  authControls: true,
  clearAuthControl: true,
  clearAuthError: undefined,
});

/**
 * @param {{prompt: AsyncIterable<any>, options: Record<string, any>}} params
 * @param {FakeMcp} mcp
 * @param {{models?: any, contextUsage?: any, usage?: any}} answers what the query answers from the start, before a test can change it
 * @returns {FakeQuery & AsyncIterable<any> & Record<string, any>}
 */
function createFakeQuery({ prompt, options }, mcp, answers) {
  /** @type {ReturnType<typeof createInputQueue<object>>} */
  const outgoing = createInputQueue();
  /** @type {AbortController | null} */
  let asking = null;
  const promptIterator = prompt[Symbol.asyncIterator]();

  const fake = {
    options,
    calls: {
      interrupt: 0,
      setPermissionMode: /** @type {string[]} */ ([]),
      setModel: /** @type {string[]} */ ([]),
      applyFlagSettings: /** @type {Record<string, unknown>[]} */ ([]),
      supportedModels: 0,
      supportedCommands: 0,
      rename: /** @type {{title: string, sessionId: string | undefined}[]} */ ([]),
      contextUsage: 0,
      usage: /** @type {({skipBehaviors?: boolean} | undefined)[]} */ ([]),
      stopTask: /** @type {string[]} */ ([]),
      sendNow: /** @type {string[]} */ ([]),
      close: 0,
    },
    modeResult: /** @type {string | Error | undefined} */ (undefined),
    models: /** @type {any[] | Error} */ (
      answers.models ?? [
        {
          value: 'default',
          resolvedModel: 'claude-opus-5-5',
          displayName: 'Default',
          description: 'Opus 5.5',
          supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        {
          value: 'sonnet',
          resolvedModel: 'claude-sonnet-5-5',
          displayName: 'Sonnet',
          description: 'Sonnet 5.5',
          supportedEffortLevels: ['low', 'medium', 'high'],
        },
      ]
    ),
    modelError: /** @type {Error | undefined} */ (undefined),
    settingsError: /** @type {Error | undefined} */ (undefined),
    commands: /** @type {any[] | Error} */ ([
      { name: 'review', description: 'Review the diff', argumentHint: '[target]' },
      { name: 'compact', description: 'Compact the conversation', argumentHint: '', builtin: true },
    ]),
    contextUsage: /** @type {Record<string, any> | Error} */ (
      answers.contextUsage === undefined
        ? { percentage: 12.4, totalTokens: 24_800, maxTokens: 200_000 }
        : answers.contextUsage
    ),
    usage: /** @type {Record<string, any> | Error} */ (answers.usage ?? planUsage(null)),
    interruptError: /** @type {Error | undefined} */ (undefined),
    stopTaskError: /** @type {Error | undefined} */ (undefined),
    canSendNow: true,
    sendNowError: /** @type {Error | undefined} */ (undefined),
    interruptOptions: /** @type {{cancelQueued?: boolean}[]} */ ([]),
    interruptReceipt: /** @type {{still_queued: string[], cancelled?: string[]} | undefined} */ (
      undefined
    ),
    [Symbol.asyncIterator]: () => outgoing.iterable[Symbol.asyncIterator](),
    async nextUserMessage() {
      const { value } = await promptIterator.next();
      return value;
    },
    emit: (/** @type {object[]} */ ...items) => items.forEach((message) => outgoing.push(message)),
    finish: () => outgoing.close(),
    fail: (/** @type {Error} */ error) => outgoing.fail(error),
    ask(
      /** @type {string} */ toolName,
      /** @type {Record<string, unknown>} */ input,
      /** @type {object} */ extra = {},
    ) {
      asking = new AbortController();
      return options.canUseTool(toolName, input, {
        signal: asking.signal,
        toolUseID: randomUUID(),
        requestId: randomUUID(),
        ...extra,
      });
    },
    abortAsk: () => asking?.abort(),
    async runHook(
      /** @type {string} */ event,
      /** @type {object} */ input,
      /** @type {string | undefined} */ toolUseId,
    ) {
      const outputs = [];
      for (const matcher of options.hooks?.[event] ?? []) {
        for (const hook of matcher.hooks) {
          outputs.push(
            await hook({ hook_event_name: event, ...input }, toolUseId, {
              signal: new AbortController().signal,
            }),
          );
        }
      }
      return outputs;
    },
    elicit: (/** @type {object} */ request) =>
      options.onElicitation(request, { signal: new AbortController().signal }),
    async interrupt(/** @type {{cancelQueued?: boolean}} */ options = {}) {
      fake.calls.interrupt += 1;
      fake.interruptOptions.push(options);
      if (fake.interruptError) {
        throw fake.interruptError;
      }
      return fake.interruptReceipt;
    },
    async setPermissionMode(/** @type {string} */ mode) {
      fake.calls.setPermissionMode.push(mode);
      if (fake.modeResult instanceof Error) {
        throw fake.modeResult;
      }
      return { mode: fake.modeResult ?? mode };
    },
    async setModel(/** @type {string} */ model) {
      fake.calls.setModel.push(model);
      if (fake.modelError) {
        throw fake.modelError;
      }
    },
    async applyFlagSettings(/** @type {Record<string, unknown>} */ settings) {
      fake.calls.applyFlagSettings.push(settings);
      if (fake.settingsError) {
        throw fake.settingsError;
      }
    },
    async supportedModels() {
      fake.calls.supportedModels += 1;
      if (fake.models instanceof Error) {
        throw fake.models;
      }
      return structuredClone(fake.models);
    },
    async supportedCommands() {
      fake.calls.supportedCommands += 1;
      if (fake.commands instanceof Error) {
        throw fake.commands;
      }
      return structuredClone(fake.commands);
    },
    async rename(/** @type {string} */ title, /** @type {string | undefined} */ sessionId) {
      fake.calls.rename.push({ title, sessionId });
    },
    async getContextUsage() {
      fake.calls.contextUsage += 1;
      if (fake.contextUsage instanceof Error) {
        throw fake.contextUsage;
      }
      return structuredClone(fake.contextUsage);
    },
    canRename: true,
    async readUsage(/** @type {{skipBehaviors?: boolean} | undefined} */ options) {
      if (answers.usage === null) {
        return null;
      }
      fake.calls.usage.push(options);
      if (fake.usage instanceof Error) {
        throw fake.usage;
      }
      return structuredClone(fake.usage);
    },
    async stopTask(/** @type {string} */ taskId) {
      fake.calls.stopTask.push(taskId);
      if (fake.stopTaskError) {
        throw fake.stopTaskError;
      }
    },
    async sendNow(/** @type {string} */ uuid) {
      fake.calls.sendNow.push(uuid);
      if (fake.sendNowError) {
        throw fake.sendNowError;
      }
    },
    close() {
      fake.calls.close += 1;
      outgoing.close();
    },
    async mcpServerStatus() {
      mcp.calls.status += 1;
      if (mcp.statusError) {
        throw mcp.statusError;
      }
      return structuredClone(mcp.servers);
    },
    async reconnectMcpServer(/** @type {string} */ name) {
      mcp.calls.reconnect.push(name);
      await mcp.reconnectGate?.();
      if (mcp.reconnectError) {
        throw mcp.reconnectError;
      }
    },
    async toggleMcpServer(/** @type {string} */ name, /** @type {boolean} */ enabled) {
      mcp.calls.toggle.push({ name, enabled });
      const server = mcp.servers.find((entry) => entry.name === name);
      if (server) {
        server.status = enabled ? 'connected' : 'disabled';
      }
    },
    ...(mcp.authControls && {
      async mcpAuthenticate(/** @type {string} */ name) {
        mcp.calls.authenticate.push(name);
        if (mcp.authenticateResult instanceof Error) {
          throw mcp.authenticateResult;
        }
        return mcp.authenticateResult;
      },
      async mcpSubmitOAuthCallbackUrl(/** @type {string} */ name, /** @type {string} */ url) {
        mcp.calls.callback.push({ name, url });
        if (mcp.callbackError) {
          throw mcp.callbackError;
        }
        const server = mcp.servers.find((entry) => entry.name === name);
        if (server) {
          server.status = 'connected';
        }
      },
    }),
    ...(mcp.clearAuthControl && {
      async mcpClearAuth(/** @type {string} */ name) {
        mcp.calls.clearAuth.push(name);
        if (mcp.clearAuthError) {
          throw mcp.clearAuthError;
        }
        const server = mcp.servers.find((entry) => entry.name === name);
        if (server) {
          server.status = 'needs-auth';
        }
      },
    }),
  };
  return fake;
}

/**
 * @param {object} [options]
 * @param {any[]} [options.past]
 * @param {Record<string, any[]>} [options.messages]
 * @param {Record<string, any> | ((options: any) => Record<string, any>)} [options.settings] what resolveSettings reports as effective
 * @param {Error} [options.settingsError] makes resolveSettings reject
 * @param {Set<string>} [options.failDelete] ids whose delete removes the transcript, then rejects
 * @param {Set<string>} [options.refuseDelete] ids whose delete rejects and removes nothing
 * @param {any} [options.models] what supportedModels answers on every query, the default list when absent
 * @param {any} [options.contextUsage] what getContextUsage answers on every query, the default usage when absent
 * @param {any} [options.usage] what the plan usage request answers on every query, an account without plan limits when absent; null leaves the request out, like an SDK that dropped it
 * @returns {{agent: Agent, queries: ReturnType<typeof createFakeQuery>[], mcp: FakeMcp, listCalls: any[], infoCalls: any[], messageCalls: any[], settingsCalls: any[], mutations: {action: string, sessionId: string, options: any}[]}}
 */
export function createFakeAgent({
  past = [],
  messages = {},
  settings = {},
  settingsError,
  failDelete = new Set(),
  refuseDelete = new Set(),
  models,
  contextUsage,
  usage,
} = {}) {
  /** @type {FakeQueryHandle[]} */
  const queries = [];
  const mcp = createFakeMcp();
  /** @type {object[]} */
  const listCalls = [];
  /** @type {{sessionId: string, options: any}[]} */
  const infoCalls = [];
  /** @type {{sessionId: string, options: any}[]} */
  const messageCalls = [];
  /** @type {any[]} */
  const settingsCalls = [];
  /** @type {{action: string, sessionId: string, options: any}[]} */
  const mutations = [];

  /**
   * @param {string} action
   * @param {string} sessionId
   * @param {{dir?: string}} options
   */
  function findForMutation(action, sessionId, options) {
    mutations.push({ action, sessionId, options });
    const info = past.find(
      (item) => item.sessionId === sessionId && (!options.dir || item.cwd === options.dir),
    );
    if (!info) {
      throw new Error(`Session ${sessionId} not found`);
    }
    return info;
  }

  const agent = /** @type {Agent} */ (
    /** @type {unknown} */ ({
      query(/** @type {any} */ params) {
        const fake = createFakeQuery(params, mcp, { models, contextUsage, usage });
        queries.push(fake);
        return fake;
      },
      async listSessions(/** @type {{limit?: number, offset?: number, dir?: string}} */ options) {
        listCalls.push(options);
        const offset = options.offset ?? 0;
        const rows = options.dir ? past.filter((info) => info.cwd === options.dir) : past;
        return rows.slice(offset, offset + (options.limit ?? rows.length));
      },
      async getSessionInfo(
        /** @type {string} */ sessionId,
        /** @type {{dir?: string}} */ options = {},
      ) {
        infoCalls.push({ sessionId, options });
        return past.find(
          (info) => info.sessionId === sessionId && (!options.dir || info.cwd === options.dir),
        );
      },
      async archiveSession(
        /** @type {string} */ sessionId,
        /** @type {{dir?: string}} */ options = {},
      ) {
        findForMutation('archive', sessionId, options).archived = true;
      },
      async unarchiveSession(
        /** @type {string} */ sessionId,
        /** @type {{dir?: string}} */ options = {},
      ) {
        findForMutation('unarchive', sessionId, options).archived = false;
      },
      async renameSession(
        /** @type {string} */ sessionId,
        /** @type {string} */ title,
        /** @type {{dir?: string}} */ options = {},
      ) {
        findForMutation('rename', sessionId, options).customTitle = title;
      },
      async deleteSession(
        /** @type {string} */ sessionId,
        /** @type {{dir?: string}} */ options = {},
      ) {
        const info = findForMutation('delete', sessionId, options);
        if (refuseDelete.has(sessionId)) {
          throw new Error('EACCES: permission denied');
        }
        past.splice(past.indexOf(info), 1);
        if (failDelete.has(sessionId)) {
          throw new Error('ENOTEMPTY: directory not empty');
        }
      },
      async forkSession(
        /** @type {string} */ sessionId,
        /** @type {{dir?: string, upToMessageId?: string}} */ options = {},
      ) {
        const info = findForMutation('fork', sessionId, options);
        const forked = { ...info, sessionId: randomUUID() };
        past.push(forked);
        return { sessionId: forked.sessionId };
      },
      async getSessionMessages(
        /** @type {string} */ sessionId,
        /** @type {{dir?: string}} */ options = {},
      ) {
        messageCalls.push({ sessionId, options });
        return messages[sessionId] ?? [];
      },
      async resolveSettings(/** @type {any} */ options) {
        settingsCalls.push(options);
        if (settingsError) {
          throw settingsError;
        }
        return {
          effective: typeof settings === 'function' ? settings(options) : settings,
          provenance: {},
          sources: [],
        };
      },
      filterEscalatingDefaultMode: (/** @type {{effective: any}} */ resolved) => resolved.effective,
    })
  );
  return { agent, queries, mcp, listCalls, infoCalls, messageCalls, settingsCalls, mutations };
}
