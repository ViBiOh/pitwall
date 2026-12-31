/** @typedef {'default'|'acceptEdits'|'plan'|'auto'|'dontAsk'|'bypassPermissions'} PermissionMode */
/** @typedef {'off'|'minimal'|'low'|'medium'|'high'|'xhigh'|'max'} EffortLevel  off and minimal are pi thinking levels, which Claude Code never offers */
/** @typedef {'idle'|'running'|'awaiting'|'background'|'failed'} SessionStatus  running: a turn or a `!` command runs; background: neither does but background tasks run */
/** @typedef {'image/png'|'image/jpeg'|'image/gif'|'image/webp'} ImageMediaType */
/** @typedef {{mediaType: ImageMediaType, data: string}} ImageAttachment  data is base64 without a data: prefix */
/** @typedef {{mediaType: ImageMediaType, bytes: number}} ImageMeta  decoded size; the data itself is never logged or replayed */
/** @typedef {{name: string, text: string}} FileAttachment  a text file of an accepted extension; name is a base name without quotes or angle brackets */
/** @typedef {{name: string, bytes: number}} FileMeta  UTF-8 size of the text; the text itself is never logged or replayed */
/** @typedef {ImageAttachment|FileAttachment} Attachment  not on the wire: what server and web pass around for one message, images and files in one list */
/** @typedef {'subagent'|'shell'|'monitor'|'workflow'|'other'} TaskKind */
/** @typedef {'sdk'|'tool'|'hook'|'stderr'|'error'} TraceKind */
/**
 * One line of the per session activity trace. Bounded ring, content free except tool names:
 * sdk = raw Claude Code message type/subtype, or pi event type, with a short summary, tool = a tool call and the
 * permission decision with its source (user, classifier, rule, mode, hook), hook = hook events,
 * stderr = Claude Code stderr, error = server side failures of the session.
 * @typedef {object} TraceEntry
 * @property {number} seq        per session, starts at 1, strictly increasing
 * @property {number} ts
 * @property {TraceKind} kind
 * @property {string} title      clamped to TRACE_TEXT_MAX_CHARS
 * @property {string | null} detail   clamped to TRACE_TEXT_MAX_CHARS
 */
/**
 * @typedef {object} BackgroundTask
 * @property {string} taskId
 * @property {TaskKind} kind
 * @property {string} description        clamped to TASK_TEXT_MAX_CHARS
 * @property {'pending'|'running'|'paused'} status
 * @property {number} startedAt          when the server first saw the task
 * @property {string | null} lastProgress   latest one line status from Claude Code, clamped
 */

/**
 * @typedef {object} SessionSummary
 * @property {string} id                 SDK session UUID (also the URL id)
 * @property {string|null} sdkSessionId  the id of the transcript the agent writes, from its first report; equals id unless the agent reports another one
 * @property {string} harness            id of the HarnessInfo the session runs on
 * @property {string} cwd                real path of the session directory, inside the server root
 * @property {string} title
 * @property {boolean} started          false until the first message or `!` command is sent; such a session has no transcript yet, is not resumed after a restart and is closed once no stream has followed it for UNSTARTED_IDLE_MS
 * @property {SessionStatus} status
 * @property {PermissionMode} permissionMode   mode actually in effect as the agent reports it
 * @property {string|null} model        the model the session started with, as ANTHROPIC_MODEL or the settings name it, else 'default'; then what system/init reported, then the ModelOption value last picked
 * @property {EffortLevel} effort  the level the session started with, defaultEffort; then what system/init reported when it does, then the level last picked
 * @property {string|null} gitBranch    branch of the session directory, a short commit id when detached, null outside a repository or before the first read
 * @property {ContextUsage|null} context   measured after every turn and model change, null before the first measure
 * @property {number} createdAt
 * @property {number} lastActivityAt     updated on send, turn end and permission events only
 * @property {number} lastTurnEndAt      when the last turn ended, createdAt before the first one
 * @property {number} turns              completed turns
 * @property {number} pending            pending permission requests
 * @property {number} queued             messages waiting behind the running turn or `!` command, `!` commands included
 * @property {WaitingMessage[]} waiting  the messages known to wait, oldest first, `!` commands left out; from an agent that does not report on each message, as pi, only those held behind a `!` command
 * @property {number} backgroundTasks    live background tasks (subagents, shells, monitors), at most MAX_TASKS
 * @property {string|null} attention     what the oldest pending request is about: the tool name, never text written by the model; "Sign in to <server>" for a link and "Auto mode: <tool>" for a classifier review
 * @property {number|null} costUsd       latest cumulative total_cost_usd, which a resumed session carries on from its transcript; a session restored after a restart shows what it had spent until its first turn ends
 * @property {string|null} error         set when status is 'failed'
 */

/** @typedef {{uuid: string, canSendNow: boolean}} WaitingMessage  uuid is the one of its user event, or of the shell event whose output waits; canSendNow: the running turn can be made to give way to it, never for a message held behind a `!` command */
/** @typedef {{percentage: number, totalTokens: number, maxTokens: number, autoCompact: boolean}} ContextUsage  percentage is rounded and may pass 100; maxTokens is the window Claude Code compacts at; autoCompact is false only when Claude Code says it does not compact on its own */
/**
 * A model Claude Code offers for the session, from supportedModels.
 * @typedef {object} ModelOption
 * @property {string} value             what POST .../model takes, an alias or a model id
 * @property {string|null} resolved     model id the value stands for, null when Claude Code did not say
 * @property {string} name              clamped to MODEL_TEXT_MAX_CHARS
 * @property {string} description       clamped to MODEL_TEXT_MAX_CHARS, may be empty
 * @property {EffortLevel[]} efforts    the effort levels the model takes, empty when it takes none
 */

/**
 * A skill or custom command of the session, from supportedCommands; Claude Code's own commands and MCP prompts are left out.
 * @typedef {object} Skill
 * @property {string} name               what follows the slash, clamped to SKILL_TEXT_MAX_CHARS
 * @property {string} description        clamped to SKILL_TEXT_MAX_CHARS, may be empty
 * @property {string} argumentHint       e.g. "<file>", clamped to SKILL_TEXT_MAX_CHARS, may be empty
 */
/** @typedef {{skills: Skill[]}} SkillsResult  GET /api/sessions/:id/skills, sorted by name, at most MAX_SKILLS */

/** @typedef {'connected'|'failed'|'needs-auth'|'pending'|'disabled'} McpStatus */
/**
 * What the UI may know about an MCP server of a live session. Built from the SDK status; the
 * server configuration (command, arguments, URL, headers, environment) never leaves the host.
 * @typedef {object} McpServerView
 * @property {string} name           untrusted text, clamped to MCP_NAME_MAX_CHARS
 * @property {McpStatus} status
 * @property {string} [source]       where the definition came from: user, project, local, plugin, claudeai, managed...; clamped
 * @property {number} toolCount
 * @property {string} [error]        only when failed; clamped, credentials in URLs removed
 * @property {'stdio'|'sse'|'http'|'other'} [transport]
 * @property {'browser'|'terminal'} [signIn]   only when needs-auth: browser = POST .../auth works; terminal = sign in from `claude` on the host (/mcp), then reconnect
 * @property {true} [signOut]        only for an http or sse server that is neither needs-auth nor disabled, when DELETE .../auth works
 */

/**
 * An agent sessions can run on. What a harness lacks is hidden for its sessions.
 * @typedef {object} HarnessInfo
 * @property {string} id
 * @property {string} label              names the agent in the UI, e.g. "Claude Code"
 * @property {boolean} modes             its sessions take permission modes and ask for approvals
 * @property {boolean} fork              its sessions can be forked; decided by the history source of the harness
 * @property {boolean} compact           it takes the /compact command
 * @property {boolean} mcpToggle         its MCP servers can be enabled and disabled from the page
 * @property {string} resumeCommand      opens a session in a terminal once the session id is appended, e.g. "claude --resume"
 */

/**
 * @typedef {object} PastSession
 * @property {string} id
 * @property {string} harness            the id of the HarnessInfo the session ran on
 * @property {string} cwd                real path of the session directory, inside the server root
 * @property {string} title              its name, else its first prompt, else 'Untitled'
 * @property {number} lastModified
 * @property {number|null} createdAt
 * @property {string|null} gitBranch
 * @property {boolean} recentlyActive    lastModified within `limits.recentMs` (may be open in a terminal)
 * @property {boolean} archived          hidden from the default list; see ArchivedFilter
 */

/**
 * @typedef {object} ServerInfo
 * @property {string} version
 * @property {string} host                os.hostname()
 * @property {string} name                --name label, default host
 * @property {boolean|null} remote        --location, else true when the server was started over SSH, else null
 * @property {string} platform            process.platform of the server, which the browser compares with its own when remote is null
 * @property {string} root                every session directory is inside it
 * @property {string} defaultCwd          directory offered for new sessions
 * @property {{label: string, path: string}[]} favorites   curated directories (--project flags, then the projects file); label is the basename
 * @property {string[]} projects          recent distinct session directories inside the root, most recent first, favorites excluded
 * @property {HarnessInfo[]} harnesses   Claude Code first; pi only when its executable was found
 * @property {string|null} defaultHarness   from --default-harness, the HarnessInfo id the New session dialog selects in advance; null when it asks
 * @property {PermissionMode[]} permissionModes   bypassPermissions only with --allow-bypass
 * @property {PermissionMode} defaultPermissionMode   from --permission-mode, else the permissions.defaultMode that Claude Code resolves from its user, project and local settings, else auto
 * @property {EffortLevel} defaultEffort   the effortLevel that Claude Code resolves from its user, project and local settings, else medium; a session started without effort gets it
 * @property {ServerLimits} limits
 * @property {ThemeInfo[]} themes        the folders of src/web/themes, by label; Default is not one of them
 */
/**
 * @typedef {object} ThemeInfo
 * @property {string} id                  the folder name, set as data-theme on the page
 * @property {string} label
 * @property {string|null} productName    shown instead of pitwall
 * @property {string|null} greeting       under the wordmark on the home view
 * @property {string|null} themeColor     #rrggbb of the browser chrome
 * @property {string|null} wakeWord       a prompt that contains it sets data-summoned on the page for a moment
 * @property {string[]} wakeReplies       one of them is overlaid on the screen on a wake call, empty for none
 */
/**
 * @typedef {object} ServerLimits
 * @property {number} maxPromptChars
 * @property {number} maxSessions        live sessions
 * @property {number} maxImages          per message
 * @property {number} maxImageBytes      decoded size of one image
 * @property {ImageMediaType[]} imageMediaTypes   what the server accepts, checked against the file signature
 * @property {number} maxFiles           text files per message
 * @property {number} maxFileBytes       UTF-8 size of one text file
 * @property {string[]} fileExtensions   lower case, with the dot, that a text file name must end with
 * @property {number} traceMaxEntries    size of the per session trace ring
 * @property {number} cleanupMaxSessions  most sessions one cleanup call acts on; a count equal to it means there may be more
 * @property {number} maxTitleChars      longest session title, after trimming
 * @property {number} maxAnswerChars     longest question or answer of an AskUserQuestion reply
 * @property {number} maxFeedbackChars   longest message that comes with a deny
 * @property {number} historyMaxLimit    largest `limit` of GET /api/history
 * @property {number} recentMs           a session modified within it counts as recently active
 */

/** @typedef {{oldStart: number, oldLines: number, newStart: number, newLines: number, lines: string[]}} PatchHunk */

/**
 * @typedef {object} PermissionRequest
 * @property {string} requestId            server-generated UUID
 * @property {'tool'|'question'|'plan'|'link'} kind
 * @property {string|null} toolUseId
 * @property {string} toolName             MCP server name for kind 'link'
 * @property {Record<string, unknown>} input   display copy (strings clamped)
 * @property {string|null} title           SDK "Claude wants to read foo.txt"
 * @property {string|null} displayName
 * @property {string|null} description
 * @property {string|null} decisionReason
 * @property {string|null} blockedPath
 * @property {string|null} agentId         set when a subagent asks
 * @property {boolean} canAlwaysAllow
 * @property {string|null} alwaysAllowLabel   e.g. "Bash(npm test:*)", "Set mode: acceptEdits"
 * @property {boolean} defaultToNo
 * @property {string|null} url             kind 'link' only, http(s) only
 * @property {string|null} message         kind 'link' only
 */

/** Session events. seq is per live session, starts at 1, strictly increasing; history events are numbered 1..n. */
/** @typedef {{seq: number, ts: number, truncated?: true}} EventBase */
/** @typedef {EventBase & {type: 'user', uuid: string, text: string, images?: ImageMeta[], files?: FileMeta[]}} UserEvent  images and files only when present */
/** @typedef {EventBase & {type: 'text_delta', blockId: string, parentToolUseId: string|null, text: string}} TextDeltaEvent */
/** @typedef {EventBase & {type: 'text', blockId: string, parentToolUseId: string|null, uuid: string, text: string}} TextEvent */
/** @typedef {EventBase & {type: 'thinking', blockId: string, parentToolUseId: string|null, uuid: string, text: string}} ThinkingEvent */
/** @typedef {EventBase & {type: 'tool_use', toolUseId: string, parentToolUseId: string|null, uuid: string, name: string, input: Record<string, unknown>}} ToolUseEvent */
/** @typedef {EventBase & {type: 'tool_result', toolUseId: string, uuid: string, isError: boolean, text: string, patch: PatchHunk[]|null, backgroundTaskId: string|null}} ToolResultEvent  backgroundTaskId: the `taskId` of the task the tool left running in the background */
/** @typedef {EventBase & {type: 'permission_request'} & PermissionRequest} PermissionRequestEvent */
/** @typedef {EventBase & {type: 'permission_resolved', requestId: string, decision: 'allow'|'deny'|'cancelled', scope: 'once'|'session'|null}} PermissionResolvedEvent */
/** @typedef {EventBase & {type: 'turn_end', ok: boolean, subtype: string, durationMs: number, costUsd: number|null, numTurns: number, errors: string[]}} TurnEndEvent */
/** @typedef {EventBase & {type: 'notice', level: 'info'|'warn'|'error', text: string}} NoticeEvent */
/** @typedef {EventBase & {type: 'retract', uuids: string[]}} RetractEvent */
/** @typedef {EventBase & {type: 'shell', uuid: string, command: string}} ShellEvent  a `!` command, logged when sent; queued or running until its shell_result */
/**
 * The end of a `!` command, with the uuid of its shell event. stdout and stderr are cleaned of
 * escape sequences and control characters other than newline and tab, keep their head and tail
 * when longer than SHELL_OUTPUT_MAX_BYTES (truncated), and hold "[binary output, N bytes]" for
 * output with NUL bytes. exitCode is null when a signal ended it, it never started, or it comes
 * from history; cancelled covers an interrupt before or while it ran. truncated takes the place
 * of the EventBase flag, which would only say the same.
 * @typedef {Omit<EventBase, 'truncated'> & {type: 'shell_result', uuid: string, stdout: string, stderr: string, exitCode: number|null, signal: string|null, timedOut: boolean, cancelled: boolean, truncated: boolean, durationMs: number}} ShellResultEvent
 */
/** @typedef {UserEvent|TextDeltaEvent|TextEvent|ThinkingEvent|ToolUseEvent|ToolResultEvent|PermissionRequestEvent|PermissionResolvedEvent|TurnEndEvent|NoticeEvent|RetractEvent|ShellEvent|ShellResultEvent} SessionEvent */

/** Stream payloads (SSE event name → data) */
/** @typedef {{protocol: 1, version: string, bootId: string, heartbeatMs: number}} HelloData */
/** @typedef {{sessions: SessionSummary[], historyRevision: number, quota: PlanQuota|null}} SessionsData  historyRevision starts at 0 when the server starts and grows by 1 after every archive, unarchive, rename, delete or cleanup that changed something; a new frame is sent each time, so a client reloads its past list whenever the number differs from the one it last saw. GET /api/sessions returns the same shape. */
/** @typedef {{percent: number, resetsAt: number|null}} QuotaWindow  percent of the window used, rounded, 100 once the limit is reached; resetsAt in epoch ms */
/** @typedef {QuotaWindow & {name: string}} ModelQuotaWindow  a weekly window that counts one model only */
/** @typedef {{fiveHour: QuotaWindow|null, week: QuotaWindow|null, models: ModelQuotaWindow[]}} PlanQuota  claude.ai plan limits, shared by every session of the account; null in SessionsData when no plan limits apply or none were read yet */
/** @typedef {{sessionId: string, logId: string, trimmed: boolean}} ResetData */
/** @typedef {{sessionId: string}} SessionGoneData */
/** @typedef {{toolUseId: string, elapsedSeconds: number}} ProgressData */
/** @typedef {{sessionId: string, models: ModelOption[]}} ModelsData  empty until Claude Code answered; a frame is sent once it lists them, and after every (re)connect replay */
/** @typedef {{sessionId: string, tasks: BackgroundTask[]}} TasksData  full snapshot, sent after every (re)connect replay and on every change */
/** @typedef {{sessionId: string, servers: McpServerView[]}} McpData  full snapshot, sent after the tasks frame on every (re)connect replay and on every change */
/** @typedef {{sessionId: string, entry: TraceEntry}} TraceData  only with ?trace=1; the whole retained ring is replayed oldest first after the models frame on every connect, then live entries */
/** @typedef {{id?: undefined} & ({event: 'hello', data: HelloData} | {event: 'sessions', data: SessionsData} | {event: 'reset', data: ResetData} | {event: 'tasks', data: TasksData} | {event: 'mcp', data: McpData} | {event: 'models', data: ModelsData} | {event: 'trace', data: TraceData} | {event: 'progress', data: ProgressData} | {event: 'session_gone', data: SessionGoneData})} UnnumberedFrame  no id: it never moves the client's last event id */
/** @typedef {{id: string, event: 'event', data: SessionEvent}} EventFrame  id is <logId>-<seq> */
/** @typedef {EventFrame|UnnumberedFrame} StreamFrame  every frame of GET /api/stream after the retry line */

/** Request and response bodies */
/** @typedef {{harness?: string, permissionMode?: PermissionMode, resume?: string, prompt?: string, images?: ImageAttachment[], files?: FileAttachment[], shell?: boolean, cwd?: string}} CreateSessionBody  harness is a HarnessInfo id, defaultHarness when absent, else claude, and not allowed with resume, which only takes a past session; permissionMode is ignored by a harness without modes; cwd is absolute and not allowed with resume; without prompt the session starts with nothing sent, so its models and skills can be read and its model, effort and mode set first; prompt may be blank only with images or files; shell: true runs prompt as a `!` command and needs a non-blank prompt and no images or files */
/** @typedef {{text: string, images?: ImageAttachment[], files?: FileAttachment[], shell?: boolean}} SendMessageBody  1 to MAX_IMAGES images and 1 to MAX_FILES files, or omit; text may be blank only with images or files; shell: true runs text (without the `!`) as a `!` command and needs non-blank text and no images or files */
/** @typedef {{permissionMode: PermissionMode}} SetModeBody */
/** @typedef {{model: string}} SetModelBody  a ModelOption value of the session; answers 200 the same shape with the model now in effect */
/** @typedef {{effort: EffortLevel}} SetEffortBody  a level the current model takes; answers 200 the same shape with the level now in effect */
/** @typedef {{decision: 'allow'|'deny', scope?: 'once'|'session', message?: string, answers?: Record<string, string>}} DecisionBody */
/** @typedef {{error: {code: string, message: string}}} ErrorBody */
/** @typedef {{sessions: PastSession[], hasMore: boolean, nextOffset: number}} HistoryPage */
/** @typedef {'include'|'only'|'exclude'} ArchivedFilter  GET /api/history?archived=, default exclude */
/** @typedef {{code: string}} LoginBody  POST /api/login, no Authorization header; one use code from the login link fragment (#login=<code>) */
/** @typedef {{token: string}} LoginResult  200; every other outcome is 401 invalid_code (unknown, expired or used), 429 rate_limited, 400 bad_request */
/** @typedef {{archived: boolean, force?: boolean}} ArchiveBody  POST /api/history/:id/archive, 200 {}; false unarchives and never needs force. Archiving a session modified within `limits.recentMs` answers 409 recently_active unless force is true. DELETE /api/history/:id?force=true answers 204, with the same 409 without it */
/** @typedef {{url: string}} McpCallbackBody  POST /api/sessions/:id/mcp/:name/auth/callback; the address the browser ended on, at most MCP_AUTH_URL_MAX_CHARS. Answers 200 McpServersResult, or 400 bad_callback or state_mismatch, 409 no_auth_flow or auth_failed */
/** @typedef {{status: 'pending', authUrl: string, paste: boolean, openedOnHost: boolean, expiresAt: number, servers: McpServerView[]} | {status: 'authorized', servers: McpServerView[]}} McpAuthResult  POST /api/sessions/:id/mcp/:name/auth, no body; paste is false for a claude.ai connector, which finishes on claude.ai; openedOnHost is true when the host's browser opener took the sign in page; 409 auth_unavailable when the server refuses OAuth here, 429 rate_limited */
/** @typedef {{servers: McpServerView[]}} McpServersResult  GET /api/sessions/:id/mcp and the answer of POST .../mcp/:name/reconnect, POST .../mcp/:name/enabled ({enabled: boolean}) and DELETE .../mcp/:name/auth (sign out, then reconnect; 409 auth_unavailable for a server without signOut, auth_failed when Claude Code refuses); 404 not_found for an unknown session or server, 409 not_live, 429 rate_limited for reconnects and sign outs of one server */
/** @typedef {{upToMessageId: string}} ForkBody  POST /api/history/:id/fork of a live or a past session, 200 {sessionId} of a new past session that holds the transcript up to and including that message */
/** @typedef {{title: string}} RenameBody  POST /api/history/:id/title, 200 {title} with the title as saved: trimmed, 1 to maxTitleChars characters, no control or format characters; works for a live session too */
/** @typedef {{action: 'archive'|'delete', cwd?: string, olderThanDays: number, includeArchived?: boolean, dryRun?: boolean}} CleanupBody  POST /api/history/cleanup; olderThanDays is an integer 0 to 3650 (0 is every past session); cwd limits it to one project inside the root; includeArchived only matters for delete; live sessions are skipped */
/** @typedef {{count: number, ids: string[]}} CleanupResult  count is what was done, or with dryRun what would be, at most the per call cap; ids lists at most the first CLEANUP_MAX_IDS of them */
export {};
