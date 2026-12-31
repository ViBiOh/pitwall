import { CLAUDE_HARNESS, SETTING_SOURCES, asClaudeEffort } from './constants.js';
import { describeHarness } from './harness.js';
import { createInputQueue } from './input-queue.js';
import { createMcpPanel } from './mcp.js';
import { toContextUsage, toModelOptions } from './models.js';
import { createNormalizer } from './normalize.js';
import { buildQueryOptions } from './session-options.js';
import { toSkills } from './skills.js';
import { shortId } from './text.js';

/** @typedef {import('./harness.js').Harness} Harness */

const SEND_NOW_CAPABILITY = 'interrupt_send_now_v1';

/**
 * Runs each live session on one Claude Code query, fed by a queue of user messages.
 * @param {object} deps
 * @param {import('./sdk.js').Agent} deps.agent
 * @param {Parameters<typeof buildQueryOptions>[0]['config']} deps.config
 * @param {Record<string, string | undefined>} deps.env
 * @param {string[]} deps.secrets never shown in the MCP panel
 * @param {() => number} deps.now
 * @param {import('./host-browser.js').OpenUrl | null} [deps.openUrl] opens MCP sign in pages on the host
 * @param {import('./harness.js').HistorySource} deps.history
 * @returns {Harness}
 */
export function createClaudeHarness({ agent, config, env, secrets, now, openUrl = null, history }) {
  const info = describeHarness(
    {
      id: CLAUDE_HARNESS,
      label: 'Claude Code',
      modes: true,
      compact: true,
      mcpToggle: true,
      resumeCommand: 'claude --resume',
    },
    history,
  );
  return {
    info,

    history,
    opensUnwritten: false,

    connect({ sessionId, resume, cwd, permissionMode, effort, broker, trace, scrub, log }) {
      const input = createInputQueue();
      const normalizer = createNormalizer({
        mode: 'live',
        now,
        onIgnored: (what) => log.debug(`session ${shortId(sessionId)} ignored ${what}`),
      });
      const query = agent.query({
        prompt: input.iterable,
        options: buildQueryOptions({
          sessionId,
          resume,
          cwd,
          env,
          config,
          permissionMode,
          effort,
          broker,
          stderr: (data) => {
            trace.add('stderr', 'stderr', data.trimEnd());
            log.debug(`claude[${shortId(sessionId)}] ${scrub(data.trimEnd())}`);
          },
        }),
      });
      const mcp = createMcpPanel({
        query,
        secrets,
        now,
        openUrl,
        label: info.label,
        canToggle: info.mcpToggle,
      });

      let takesSendNow = false;

      async function* messages() {
        for await (const message of query) {
          yield () => {
            trace.addMessage(message);
            if (message.type === 'system' && message.subtype === 'init') {
              takesSendNow = message.capabilities?.includes(SEND_NOW_CAPABILITY) === true;
            }
            return normalizer.push(message);
          };
        }
      }

      return {
        messages: messages(),

        deliver(uuid, content) {
          input.push({
            type: 'user',
            message: { role: 'user', content },
            parent_tool_use_id: null,
            origin: { kind: 'human' },
            uuid,
          });
        },

        async interrupt() {
          const receipt = await query.interrupt({ cancelQueued: true });
          return receipt?.cancelled ?? [];
        },

        get canSendNow() {
          return query.canSendNow && takesSendNow;
        },

        sendNow: (uuid) => query.sendNow(uuid),

        stopTask: (taskId) => query.stopTask(taskId),

        setMode: async (mode) => (await query.setPermissionMode(mode))?.mode,

        setModel: (model) => query.setModel(model),

        async setEffort(level) {
          const effortLevel = asClaudeEffort(level);
          if (effortLevel === undefined) {
            throw new Error(`Claude Code has no ${level} effort`);
          }
          await query.applyFlagSettings({ effortLevel });
        },

        models: async () => toModelOptions(await query.supportedModels()),

        contextUsage: async () =>
          toContextUsage(await query.getContextUsage({ detail: 'summary' })),

        // Read where Claude Code reads it, since Claude Code names its model only with the first message
        async startModel() {
          if (env.ANTHROPIC_MODEL) {
            return env.ANTHROPIC_MODEL;
          }
          const resolved = await agent.resolveSettings({
            cwd,
            settingSources: [...SETTING_SOURCES],
          });
          return typeof resolved.effective.model === 'string' ? resolved.effective.model : null;
        },

        skills: async () => toSkills(await query.supportedCommands()),

        get canRename() {
          return query.canRename;
        },

        rename: (title, transcriptId) => query.rename(title, transcriptId),

        readUsage: () => query.readUsage({ skipBehaviors: true }),

        mcp,

        close() {
          input.close();
          query.close();
          mcp.close();
        },
      };
    },
  };
}
