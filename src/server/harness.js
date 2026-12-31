/** @typedef {import('../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../protocol.js').EffortLevel} EffortLevel */
/** @typedef {import('../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../protocol.js').ContextUsage} ContextUsage */
/** @typedef {import('../protocol.js').Skill} Skill */
/** @typedef {import('./normalize.js').Output} Output */

/**
 * What a harness needs to start the agent of one live session.
 * @typedef {object} ConnectParams
 * @property {string} sessionId
 * @property {boolean} resume the agent carries on the transcript named by sessionId
 * @property {string} cwd
 * @property {PermissionMode} permissionMode
 * @property {EffortLevel} effort
 * @property {ReturnType<typeof import('./permission-broker.js').createPermissionBroker>} broker
 * @property {ReturnType<typeof import('./trace.js').createTrace>} trace
 * @property {(text: string) => string} scrub
 * @property {import('./log.js').Logger} log
 */

/**
 * The running agent of one live session.
 * @typedef {object} Connection
 * @property {AsyncIterable<() => Output[]>} messages ends when the agent exits; each item reads one message of the agent, so a message that fails to read is the only one lost
 * @property {(uuid: string, content: unknown) => void} deliver content is a list of Messages API content blocks
 * @property {() => Promise<string[]>} interrupt stops the running turn and drops what the agent queued; resolves to the uuids of the dropped messages
 * @property {boolean} canSendNow the running agent can make its turn give way to a message it has queued
 * @property {(uuid: string) => Promise<void>} [sendNow] makes the running turn give way to a message the agent reported as queued; what else is queued goes along. Absent when the harness never can
 * @property {(taskId: string) => Promise<void>} stopTask
 * @property {(mode: PermissionMode) => Promise<string | undefined>} [setMode] absent when the harness has no permission modes; resolves to the mode the agent reports in effect, when it reports one
 * @property {(model: string) => Promise<void>} setModel
 * @property {(effort: EffortLevel) => Promise<void>} setEffort
 * @property {() => Promise<ModelOption[]>} models
 * @property {() => Promise<ContextUsage | null>} contextUsage
 * @property {() => Promise<string | null>} startModel the model the agent starts on, read before the agent reports one
 * @property {() => Promise<Skill[]>} skills
 * @property {boolean} canRename the running agent takes a new title, which it would otherwise write back over a renamed transcript
 * @property {(title: string, transcriptId: string) => Promise<void>} rename
 * @property {() => Promise<Record<string, unknown> | null>} readUsage the plan usage of the account, null when the agent has none
 * @property {ReturnType<typeof import('./mcp.js').createMcpPanel>} mcp
 * @property {() => void} close
 */

/**
 * One past session as a history source lists it.
 * @typedef {object} SessionRow
 * @property {string} sessionId
 * @property {string} harness
 * @property {string | null} cwd the directory the session ran in, as the agent recorded it
 * @property {string} title empty when the session has none
 * @property {number} lastModified
 * @property {number | null} createdAt
 * @property {string | null} gitBranch
 * @property {boolean} archived
 */

/**
 * Where the past sessions of a harness are read and changed. A transcript is read once by `read`,
 * then mapped by `outputs` or searched by `image`, so concurrent readers share one read.
 * @typedef {object} HistorySource
 * @property {string} harness
 * @property {(options: {dir?: string, limit: number}) => Promise<SessionRow[]>} list the newest `limit` sessions, newest first, of one directory when `dir` is given
 * @property {(sessionId: string, dir?: string) => Promise<SessionRow | undefined>} info
 * @property {(sessionId: string, dir: string) => Promise<unknown[]>} read the messages of a transcript
 * @property {(messages: unknown[]) => Output[]} outputs
 * @property {(messages: unknown[], uuid: string, index: number) => {mediaType: string, data: string} | undefined} image an image of a user message, unchecked
 * @property {(sessionId: string, dir: string, archived: boolean) => Promise<void>} archive
 * @property {(sessionId: string, dir: string) => Promise<void>} remove
 * @property {(sessionId: string, title: string, dir: string) => Promise<void>} rename renames a session whose agent is not running
 * @property {((sessionId: string, dir: string, upToMessageId: string) => Promise<string>) | null} fork resolves to the id of the copy, null when the harness cannot fork
 */

/**
 * One kind of agent that live sessions run on.
 * @typedef {object} Harness
 * @property {import('../protocol.js').HarnessInfo} info its label names the agent in messages
 * @property {(params: ConnectParams) => Connection} connect
 * @property {HistorySource} history
 * @property {boolean} opensUnwritten the agent opens a session by its id before writing a transcript for it, so a restored session it never answered starts again under that id
 */

/**
 * `fork` is what the history source can do, so the flag cannot disagree with it.
 * @param {Omit<import('../protocol.js').HarnessInfo, 'fork'>} info
 * @param {HistorySource} history
 * @returns {import('../protocol.js').HarnessInfo}
 */
export function describeHarness(info, history) {
  return { ...info, fork: history.fork !== null };
}
