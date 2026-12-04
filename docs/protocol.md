# Wire protocol

Types live in `src/protocol.js`. Timestamps are milliseconds since the Unix epoch. Every limit named below is defined in `src/server/constants.js`.

## Request pipeline

Every request, in order:

1. Security headers are set on the response.
2. `Host` must be `localhost`, `127.0.0.1` or `[::1]`, with an optional port: otherwise 403 `forbidden_host`.
3. Paths outside `/api/` are static: GET only (405 otherwise), exact match on the raw path, 404 when unknown. Static responses carry `Vary: Accept-Encoding` and the `Cache-Control: no-store` of every response, so a plain reload always gets the files the server holds, which it reads once at startup. The files are compressed once at startup: with an `Accept-Encoding` that allows it the response is brotli or gzip (`Content-Encoding`, brotli preferred, only when smaller than the file). Besides the files of `files.json`, the server serves `/themes.css`, built from the `theme.json` of every folder under `src/web/themes`, and the SVG files of those folders at `/themes/<id>/<file>.svg`.
4. `POST /api/login` is the one `/api` route without a token (see Login). Every other `/api/*` route needs `Authorization: Bearer <token>` (`TOKEN_RE`): otherwise 401 `unauthorized` with `WWW-Authenticate: Bearer`.
5. Non-GET needs `Origin` equal to `http://<Host>`: otherwise 403 `forbidden_origin`.
6. Routing: unknown path 404, wrong method 405 with `Allow`. Path ids must be UUIDs, compared in lower case; the `:name` of the MCP routes is any percent encoded text, and `:index` is a decimal number from 0 to 999 with no leading zero. This comes before the body is read because the body limit belongs to the route.
7. A body needs `Content-Type: application/json` (415), at most the route's limit (413) and valid JSON (400 `invalid_json`). The limit is `MAX_BODY_BYTES`, or `MAX_IMAGE_BODY_BYTES` for `POST /api/sessions` and `POST /api/sessions/:id/messages`, the two routes that take images. At most `MAX_CONCURRENT_LARGE_BODIES` of those are in flight at once: the next one gets 429 `rate_limited` with `Retry-After`.
8. Strict validation: unknown keys, wrong types or out of range values give 400 `bad_request`. An image over `MAX_IMAGE_BYTES` gives 413 `payload_too_large`.
9. The handler. The session layer throws domain errors (`bad_request`, `not_found`, `not_live`, `session_live`, `session_busy`, `recently_active`, `already_live`, `mode_rejected`, `model_rejected`, `no_auth_flow`, `auth_failed`, `auth_unavailable`, `bad_callback`, `state_mismatch`, `too_many_sessions`, `too_many_streams`, `queue_full`, `rate_limited`, `shutting_down`) and only the routes map them to HTTP statuses. A 429 carries `Retry-After` in seconds where waiting helps. Unexpected failures give a generic 500 `internal`. A client that aborts mid-body is dropped without an error log.

Errors always look like `{"error":{"code":"…","message":"…"}}`.

## Endpoints

| Method | Path | Body | Success | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/login` | `LoginBody` | 200 `LoginResult` | 400, 401 `invalid_code`, 403, 405, 413, 415 `unsupported_media_type`, 429 `rate_limited` |
| GET | `/api/info` |  | 200 `ServerInfo` |  |
| GET | `/api/sessions` |  | 200 `SessionsData` |  |
| POST | `/api/sessions` | `CreateSessionBody` | 201 `{session}` | 400, 403 `bypass_disabled`, 404, 409 `already_live` or `session_busy`, 429, 503 `shutting_down` |
| POST | `/api/sessions/:id/messages` | `SendMessageBody` | 202 `{uuid}` | 400, 404, 409 `not_live`, 429 `queue_full` |
| POST | `/api/sessions/:id/interrupt` | empty or `{}` | 202 `{}` | 400 for any other body, 404 |
| POST | `/api/sessions/:id/mode` | `SetModeBody` | 200 `{permissionMode}` | 400, 403, 404, 409 `not_live` or `mode_rejected` |
| POST | `/api/sessions/:id/model` | `SetModelBody` | 200 `{model}` | 400 (also a model the session does not offer), 404, 409 `not_live` or `model_rejected` |
| POST | `/api/sessions/:id/permissions/:requestId` | `DecisionBody` | 200 `{}` | 400, 404 |
| GET | `/api/sessions/:id/mcp` |  | 200 `McpServersResult` | 404, 409 `not_live` |
| GET | `/api/sessions/:id/skills` |  | 200 `SkillsResult` | 404, 409 `not_live` |
| POST | `/api/sessions/:id/mcp/:name/reconnect` | empty or `{}` | 200 `McpServersResult` | 404, 409 `not_live`, 429 `rate_limited` |
| POST | `/api/sessions/:id/mcp/:name/enabled` | `{enabled}` | 200 `McpServersResult` | 400, 404, 409 `not_live` |
| POST | `/api/sessions/:id/mcp/:name/auth` | empty or `{}` | 200 `McpAuthResult` | 404, 409 `not_live` or `auth_unavailable`, 429 `rate_limited` |
| POST | `/api/sessions/:id/mcp/:name/auth/callback` | `McpCallbackBody` | 200 `McpServersResult` | 400 `bad_callback` or `state_mismatch`, 404, 409 `not_live`, `no_auth_flow` or `auth_failed` |
| DELETE | `/api/sessions/:id` |  | 204 | 404 |
| GET | `/api/history?offset=0&limit=50&cwd=<dir>&archived=exclude` |  | 200 `HistoryPage` | 400 |
| GET | `/api/history/:id` |  | 200 `{session, events, trimmed}` | 404 |
| GET | `/api/history/:id/images/:uuid/:index` |  | 200 image bytes | 404 |
| POST | `/api/history/:id/title` | `RenameBody` | 200 `{title}` | 400, 404, 409 `session_live` or `session_busy` |
| POST | `/api/history/:id/archive` | `ArchiveBody` | 200 `{}` | 400, 404, 409 `session_live`, `session_busy` or `recently_active` |
| DELETE | `/api/history/:id?force=true` |  | 204 | 400, 404, 409 `session_live`, `session_busy` or `recently_active` |
| POST | `/api/history/cleanup` | `CleanupBody` | 200 `CleanupResult` | 400 |
| GET | `/api/stream?session=<uuid>&trace=1` |  | 200 `text/event-stream` | 400, 429 `too_many_streams` |

`ServerInfo`: `version`, `host` (the machine's hostname), `name` (`--name`, default the host), `root`, `defaultCwd`, `favorites` (`{label, path}`, label is the basename), `projects` (recent distinct session directories, favorites excluded, at most `MAX_RECENT_PROJECTS`), `permissionModes`, `defaultPermissionMode`, `limits` and `themes`. Every path is a real path inside `root`. `defaultPermissionMode` is `--permission-mode`, else the `permissions.defaultMode` that Claude Code resolves from its settings (an escalating mode that only a project file asks for is ignored), else `auto`. A setting that cannot be used (an unknown mode, `bypassPermissions` without `--allow-bypass`, or settings that cannot be read) also falls back to `auto`. A session created without `permissionMode` starts in `defaultPermissionMode`.

`limits` is `{maxPromptChars, maxSessions, maxImages, maxImageBytes, imageMediaTypes, traceMaxEntries, cleanupMaxSessions, maxTitleChars}`: the prompt length, the live session count, the images per message, the decoded size of one image, the accepted image media types, the size of the trace ring, the most sessions one cleanup acts on and the longest session title. Clients read them from here instead of keeping copies.

`themes` lists `ThemeInfo` `{id, label, productName, greeting, themeColor}` by label, one per folder of `src/web/themes`; the built in Default theme is not part of it. The page sets `data-theme` to the id, which `/themes.css` styles; `productName`, `greeting` and `themeColor` are null when the theme leaves them out.

`HistoryPage` is `{sessions, hasMore, nextOffset}`. Without `cwd` it lists the sessions of every project inside the root, with `cwd` only those of that directory (400 when it is not an existing directory inside the root). Every `PastSession` has its `cwd`. Sessions whose directory is gone or outside the root are left out. `nextOffset` counts the rows consumed from the underlying list, including live sessions and sessions that are filtered out, so clients pass it as the next `offset` instead of computing one. A scan stops after `HISTORY_MAX_SCAN` rows with `hasMore: true`, so a page can be short or empty while more follows. `archived` is `exclude` (the default), `only` or `include`; rows it hides count in `nextOffset` like live sessions do.

Archiving or deleting a session that was modified within `RECENT_MS` answers 409 `recently_active`, because it may be open in a terminal: the request goes through with `force: true` in the archive body or `?force=true` on the delete. Unarchiving never needs it, and `force` never bypasses `session_live`. A session that is being resumed or deleted by another request answers 409 `session_busy`.

Archiving, unarchiving and deleting (`archiveSession`, `unarchiveSession` and `deleteSession` of the SDK) only work on a session whose directory is an existing directory inside the root, otherwise 404, like an unknown id. A session that is live in this server gives 409 `session_live`: close it first. Deleting removes the transcript for good; when Claude Code removes it but fails on the `{sessionId}/` subagent directory, the server removes that directory itself, only inside a project directory of `projects` under the Claude Code config directory, never through a symlink, and logs what happened. `CleanupBody.olderThanDays` is an integer from 0 to `CLEANUP_MAX_DAYS` (0 is every past session; otherwise a session must be strictly older). A cleanup skips live sessions, sessions modified within `RECENT_MS` (they may be open in a terminal) and archived sessions, except that `includeArchived` takes them for `delete`. It looks at the first `CLEANUP_MAX_SCAN` rows and acts on at most `CLEANUP_MAX_SESSIONS` sessions per call, so `limits.cleanupMaxSessions` as a count means there may be more. `CleanupResult.ids` lists at most `CLEANUP_MAX_IDS` ids. A session that fails is skipped with a warning in the log. Every call is logged at info level with the action and the count, never in a session trace.

`POST /api/history/:id/title` renames a live or a past session. The title is trimmed and must then hold 1 to `TITLE_MAX_CHARS` characters with no control or format characters (400 otherwise). A live session tells its running Claude Code through the `rename_session` control request, which the SDK wrapper exposes without declaring it in `sdk.d.ts`; the title then shows in the session's summary. A live session whose Claude Code cannot take it (a failed session, or an SDK without that request) and a past session get a title entry appended to the transcript with `renameSession` of the SDK, and a past rename grows `historyRevision`. Either way Claude Code shows the new title in `claude --resume`. A recent change does not block a rename: it never takes a session away from a terminal. A rename that races a resume or a delete of the same past session answers 409 `session_busy`, and a past session that turned live in between 409 `session_live`.

`GET /api/sessions/:id/skills` lists what `/` offers in the session besides Claude Code's own commands: user, project and plugin skills and custom commands, from `supportedCommands`. MCP prompts are left out, they belong to the MCP panel. Each `Skill` is `{name, description, argumentHint}`, cleaned of control characters and clamped to `SKILL_TEXT_MAX_CHARS`; a name seen twice keeps its first row. The list is sorted by name and holds at most `MAX_SKILLS`. It is read on every call, so skills Claude Code finds later in the session show up the next time.

`SessionsData.historyRevision` starts at 0 and grows by 1 after every call above that changed something (not after a dry run or an empty cleanup), and each growth sends a `sessions` frame, so every connected client reloads its past list when the number differs from the one it holds.

`CreateSessionBody.cwd` is an absolute path of at most `MAX_CWD_CHARS` characters. The server resolves it with `realpath` and requires an existing directory inside the root: 400 `bad_request` otherwise, and when it comes with `resume`. A resumed session keeps the directory it was started in, and resuming one outside the root is a 404.

`images` in `CreateSessionBody` and `SendMessageBody` is 1 to `MAX_IMAGES` items `{mediaType, data}`: `mediaType` is `image/png`, `image/jpeg`, `image/gif` or `image/webp`, `data` is canonical base64 (no `data:` prefix, no whitespace) of at most `MAX_IMAGE_BYTES` bytes whose first bytes match the type. `text` and `prompt` may be blank only when there are images. A session's `user` event carries `images: [{mediaType, bytes}]` when there were images, never the data, and history does the same. `GET /api/history/:id/images/:uuid/:index` answers the image itself, read from the transcript of the session (live or past): `:uuid` is the `user` event's uuid and `:index` the position in its `images`. The body is the raw bytes with the image's media type as `Content-Type`. The image is checked again like an upload (type, canonical base64, size, signature), since anyone with the user's rights can edit the transcript: 404 `not_found` when the session, the message or the image is missing, or when the check fails.

`DecisionBody`: `scope` defaults to `once` and is only valid with `allow` (`session` needs `canAlwaysAllow`). `message` is only valid with `deny`. `answers` is required when allowing a `question` request (every key must be one of its questions) and forbidden otherwise.

Resuming (`resume` in `CreateSessionBody`): a live session that has not failed gives 409 `already_live`, a failed one is replaced. While the server shuts down, creating a session gives 503 `shutting_down`.

A message that would put more than `MAX_QUEUED_MESSAGES` messages, or more than `MAX_QUEUED_BYTES` bytes, in line behind the running turn gives 429 `queue_full`. Claude Code's own report of what still waits frees the room. `SessionSummary.queued` counts the messages waiting behind the running turn, from that same report, and is 0 when no turn runs. Claude Code can take a waiting message between two tool calls without a turn of its own, so the count can stay one too high until the turn ends.

`SessionSummary.model` is the model `system/init` reports, then the `ModelOption` value last picked with `POST .../model`. `SessionSummary.context` is `{percentage, totalTokens, maxTokens, autoCompact}` from Claude Code's context usage, measured once `system/init` arrives (right away for a resumed session, since Claude Code sends `system/init` only with the first message, and its models are read then too), after every turn and after a model change; it is `null` until the first measure, a failed measure keeps the previous one, and `percentage` is rounded and may pass 100. `maxTokens` is the window Claude Code compacts at. `SessionSummary.costUsd` is the latest `total_cost_usd`, which a Claude Code process counts from 0; a session restored after a restart adds it to what it had spent before, kept in the live session list, while a session resumed by hand starts from 0. `autoCompact` is `false` only when Claude Code reports that it does not compact on its own; the page then offers to compact by hand once usage reaches the warning level, by sending `/compact` as a message.

`SessionSummary.gitBranch` is the branch of the session directory, read from the `HEAD` of the repository that holds it (the search goes up past `root`, follows the `gitdir:` of a worktree, and reads only regular files of at most `GIT_FILE_MAX_BYTES`). It is read when the session starts and after every turn, is a `GIT_SHORT_SHA_CHARS` commit id when `HEAD` is detached, is clamped to `GIT_BRANCH_MAX_CHARS`, and is `null` outside a repository or before the first read. `resumedFromBranch` is the branch the transcript recorded when the session last ran, set only for a resumed session; the UI warns when it differs from `gitBranch`.

`SessionSummary.attention` is what the oldest pending request is about, never text written by the model: the tool name for a tool, question or plan request, `Sign in to <server>` for a link and `Auto mode: <tool>` for a call that auto mode could not review.

`agentProgressSummaries` is on for every session, so Claude Code makes extra model calls to write the progress lines of subagents (`BackgroundTask.lastProgress`).

## Login

The token is long lived and never goes in a URL. `node bin/pitwall.js url` (also `make url` and `make start`) mints a login code and prints `http://127.0.0.1:<urlPort>/#login=<code>`. A code is 16 random bytes in base64url (22 characters), valid for `LOGIN_CODE_TTL_MS` and for one use. At most `MAX_LOGIN_CODES` are valid at once (a new one drops the oldest) and minting never ends another. Only the hash of a code is kept, as a file in the `logins` directory of the state directory (mode 0600), which is how the command line can mint codes while the server runs. `--rotate-token` ends every code and the old token when the server starts.

`POST /api/login` takes `{code}` without an `Authorization` header and answers 200 `{token}`. It has the same Host and Origin checks as any other POST. An unknown, expired or used code gives 401 `invalid_code`, one failure for all three. A malformed code is 400 `bad_request`. After `LOGIN_MAX_FAILURES` failures within `LOGIN_FAILURE_WINDOW_MS` (counted for all clients together, because they all arrive through one forwarded port) every attempt that is not a valid code gets 429 `rate_limited` with `Retry-After` until the window is over. A valid code is always accepted, even then: codes cannot be guessed, so the throttle only slows what fails. The body is limited to `MAX_LOGIN_BODY_BYTES`.

## MCP servers

`McpServerView` is `{name, status, source?, toolCount, error?, transport?, signIn?}` for each server of a live session, and the `mcp` frame and every answer carry the full list. `name`, `source` and `error` are text that a server author controls: control and format characters are removed, they are cut at `MCP_NAME_MAX_CHARS`, `MCP_SOURCE_MAX_CHARS` and `MCP_ERROR_MAX_CHARS`, `error` exists only for a `failed` server, and credentials in URLs and anything shaped like a token are replaced by `[redacted]`. The configuration (command, arguments, URL, headers, environment) and the tool descriptions never leave the host. At most `MAX_MCP_SERVERS` servers are listed. `:name` is the name as listed.

Claude Code sends no message when a server changes, so the server asks for the status every `MCP_POLL_MS` while at least one stream follows the session, and sends an `mcp` frame when it differs. `reconnect` is allowed once per `MCP_RECONNECT_MIN_INTERVAL_MS` for each server (429 `rate_limited`). `reconnect` and `enabled` wait for Claude Code for at most `MCP_ACTION_TIMEOUT_MS` and always answer 200 with the status as it is then, so a failed reconnect shows `failed` and its `error`.

Signing in to a `needs-auth` server (`signIn: "browser"`) uses two control requests that Claude Code serves in a headless session and that the SDK wrapper exposes without declaring them in `sdk.d.ts`, so they are used only when they exist (otherwise `signIn` is `"terminal"`: sign in from `claude` on the host with `/mcp`, then reconnect; a reconnect alone is enough, tokens are read again from the Claude Code config directory). `POST .../auth` starts the flow and answers `{status: "pending", authUrl, paste, openedOnHost, expiresAt, servers}` (or `{status: "authorized", servers}` when the server is already signed in). `authUrl` is an `http` or `https` address without credentials of at most `MCP_AUTH_URL_MAX_CHARS` characters. The flow lasts `MCP_AUTH_FLOW_TTL_MS` (the time Claude Code listens for the redirect) and starts at most once per `MCP_AUTH_MIN_INTERVAL_MS` for a server; at most `MAX_MCP_AUTH_FLOWS` are pending in a session. The user signs in at `authUrl`, and the browser is redirected to `http://localhost:<port>/callback?code=…&state=…`, where only Claude Code on the host listens. With `paste: true` the server first runs the host's browser opener with `authUrl` (`$BROWSER` when it names a lone program, else `open` on macOS or `xdg-open`; never through a shell; `--no-host-browser` turns it off): `openedOnHost` is true when it exited with 0 or still runs after `HOST_BROWSER_SETTLE_MS`, and it is never killed. On a remote workspace whose opener reaches the laptop browser and forwards local callbacks, the redirect then reaches Claude Code by itself and the `mcp` frames show the server connecting. Otherwise the user pastes the address the browser ended on into `POST .../auth/callback` as `{url}`. The server accepts it only when its origin and path are those of the pending flow's redirect address and its `state` equals the flow's (400 `bad_callback` or `state_mismatch`, and 409 `no_auth_flow` when nothing is pending, the flow expired, was used, or `MCP_AUTH_MAX_ATTEMPTS` addresses were wrong). It then hands the address to Claude Code once and the flow is over, whatever the outcome: a refusal is 409 `auth_failed`. With `paste: false` (a claude.ai connector) the sign in finishes on claude.ai and the `mcp` frames show the server leaving `needs-auth`. The pasted address, authorization codes and tokens are never logged or traced.

## Stream

`GET /api/stream[?session=<uuid>]` with `Authorization` and an optional `Last-Event-ID`. It is read with `fetch`, not `EventSource`.

Frames, in order:

1. `retry: <SSE_RETRY_MS>`
2. `hello`: `{protocol, version, bootId, heartbeatMs}` (`PROTOCOL_VERSION`, `HEARTBEAT_MS`). A client compares `protocol` with the one it was built for and `version` with the version of the `/api/info` it loaded, and offers a reload when they differ.
3. `sessions`: `{sessions, historyRevision}`, on connect and then on every summary change, at most one per `SUMMARY_COALESCE_MS`
4. With a session: `session_gone` when unknown, otherwise `reset` (`{sessionId, logId, trimmed}`) followed by every retained event, or only the events after `Last-Event-ID` when it is usable
5. Then `tasks`: `{sessionId, tasks}`, the full list of background tasks, `mcp`: `{sessionId, servers}`, the full list of MCP servers, `models`: `{sessionId, models}`, the `ModelOption` list `{value, resolved, name, description}` that Claude Code offers (empty until it answered, at most `MAX_MODELS`, text cleaned and cut at `MODEL_TEXT_MAX_CHARS`, a value that cleaning would change left out), and with `trace=1` the whole trace ring, oldest first, as `trace` frames `{sessionId, entry}`
6. `event` frames with `id: <logId>-<seq>` and a `SessionEvent`, `progress` frames without id (never logged), `tasks` and `mcp` frames with every change, a `models` frame once Claude Code lists them, `trace` frames with every new entry, `session_gone` when the session closes

`tasks`, `mcp`, `models` and `trace` frames have no id: they never move the client's last event id, and a reconnect replays the current list and ring whatever `Last-Event-ID` says. `tasks` and `mcp` always carry the whole list, so a client replaces what it has. `trace` needs a `session` (400 otherwise) and the value `1`.

`Last-Event-ID` matches `^([0-9a-f]{16})-(\d{1,15})$`. It is usable when the `logId` matches and `evictedThrough <= seq <= lastSeq`. Anything else forces a reset.

A `: ping` comment is sent every `HEARTBEAT_MS`. Replay and live events go through one sequential writer that waits for the socket to drain, so a large replay never piles up in memory. A client that lets more than `SSE_MAX_BUFFERED` bytes of live events queue up, or that does not drain within `SSE_DRAIN_TIMEOUT_MS`, is disconnected and replays on reconnect. At most `MAX_STREAMS` streams are open: one more gets 429 `too_many_streams` as a plain JSON error, before any event stream header, and no open stream is closed. A slot is free again as soon as one stream closes.

## Event log

Each live session keeps an in-memory log of at most `LOG_MAX_EVENTS` events and `LOG_MAX_BYTES` bytes. A `permission_request` that is still pending is never evicted, so a reconnecting client always sees it. `text_delta` events count toward the byte limit but not toward the event limit, so one long answer cannot push the history out. A final `text` event removes the `text_delta` events of its block, and a `turn_end` removes those of a block that never finished. History events have `ts` 0: the transcript has no times. Strings longer than `MAX_STRING` characters are cut and the event gets `truncated: true`. `seq` starts at 1. History loaded on resume is numbered like live events.

## Session status and background tasks

`SessionSummary.status` is `running` while a turn runs or Claude Code reports a turn of its own (a finished background task can wake Claude without a prompt), `awaiting` with a pending request, `background` when no turn runs but background tasks do, `idle`, or `failed`. `backgroundTasks` counts the live tasks, and the `tasks` frame lists them: `{taskId, kind, description, status, startedAt, lastProgress}` with `kind` one of `subagent`, `shell`, `monitor`, `workflow`, `other`. Membership follows the full list Claude Code reports after every change, so a task whose end was never reported cannot stay stuck, and ambient tasks are left out. At most `MAX_TASKS` tasks are kept. A failed session has none.

## Trace

Every live session keeps a ring of the last `TRACE_MAX_ENTRIES` entries `{seq, ts, kind, title, detail}`: `sdk` for Claude Code message types with counts and statuses, `tool` for tool names and their permission decisions with the deciding party, `hook` for the outcome and exit code of the permission hooks (`PreToolUse`, `PermissionRequest`, `PermissionDenied`; other hooks and all hook output are left out), `stderr` for Claude Code stderr (always kept as Claude Code wrote it, written to the server log only with `--debug`) and `error` for server side failures. Text is clamped to `TRACE_TEXT_MAX_CHARS` and holds no prompts, outputs, tool input or denial reasons, with the exception of what Claude Code writes to stderr. The access token, the values of environment variables whose name says they hold a credential (`TOKEN`, `SECRET`, `KEY`, `PASSWORD`, `AUTH`) and anything shaped like a token are replaced by `[redacted]` wherever they appear, and the same replacement applies to the log lines that carry Claude Code stderr, to the reason of a failed session (its log line, its notice and `SessionSummary.error`) and to uncaught exceptions.

## Permission requests

`permission_request` events carry kind `tool`, `question`, `plan` or `link`. There is no timeout: a request waits until a decision, an interrupt, the session closing or shutdown, and then it is denied. A decision of scope `session` forwards the SDK's own suggestions with every destination forced to `session`.

A request whose input would be truncated in the log (a string over `MAX_STRING`) is never shown cut. It is denied immediately, the SDK receives a denial, and a `notice` of level `error` says the input was too large to review in the browser.

`alwaysAllowLabel` has one line per suggested update: `Allow Bash(npm test:*)` for a rule (the behavior then the rule), `Set mode: acceptEdits` for a mode change and `Add directory: /x` for a directory. Lines are never truncated and the rule count is the number of lines.

A call that auto mode could not review never reaches `canUseTool` in a headless session: Claude Code denies it, reports it to the `PermissionDenied` hook and moves on. The hook input carries only a `reason` text, so the server recognizes the two exact messages Claude Code uses for that case (`Classifier unavailable` and `Classifier unavailable - blocking for safety`, whole string) and answers with a normal `permission_request` of kind `tool` (`defaultToNo` set, `agentId` set when a subagent made the call). Every other denial, including a safety monitor block that says "no verdict, do not retry", stays denied and is never asked. Allowing it tells Claude it may retry (`retry: true`) and lets that exact call (same tool, same input, same agent) through once at the next `PreToolUse` hook, within `RETRY_APPROVAL_TTL_MS`. Denying, interrupting, closing or changing the permission mode leaves it denied.
