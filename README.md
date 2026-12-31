<p align="center"><img src="docs/assets/hero.svg" alt="pitwall: two agent cars race past the pit wall while the crew calls the strategy" width="100%"></p>

**The server is the track, your agents are the drivers, you call the box.** A web UI for Claude Code and pi on remote hosts.

pitwall runs on a remote host (a dev box, a VM, a server) next to your code, and you use it from your laptop's browser through an SSH tunnel. Sessions run on the host with its files, tools, MCP servers and credentials, keep going when you close the tab, and can be resumed later. It is built on the Claude Agent SDK.

- Several sessions at once, across the projects under one root, with resume, archive and cleanup of past sessions.
- Sessions on Claude Code, or on [pi](https://github.com/earendil-works/pi) when it is installed on the host.
- Approvals in the page: allow once, deny with feedback, or allow for the session. Questions and plans have their own cards.
- MCP servers, skills and custom commands, background tasks, images and text files in messages, code coloured by language.
- Installable as an app: a window and dock icon of its own per server, with app shortcuts for new, close and delete session.
- No build step, no database, no account: one Node process and files in your state directory.

<p align="center"><img src="docs/assets/screenshot.svg" alt="The pitwall page with made up data. The sidebar lists sessions as cards grouped by project, each with its status, model, mode, branch, context use, cost and turns: one session needs an answer and shakes, one is running, one finished while unread and shows in bold. The header holds the model, effort and permission mode selects. The open session shows its file reads, an edit, a review subagent and a test run that finished in the background, and a question from Claude with three options above the composer." width="100%"></p>

## How it works

<p align="center"><img src="docs/assets/architecture.svg" alt="The browser on your laptop opens 127.0.0.1:33044, which ssh forwards through the SSH tunnel to a Unix socket with mode 0600 on the remote host. pitwall, one Node process, checks every request and drives Claude Code sessions through the Claude Agent SDK. The sessions use your repositories, tools, hooks, MCP servers and settings on the host, and reach the Anthropic API as Claude Code does in a terminal." width="100%"></p>

- Everything runs on the host: Claude Code, its tools, your repositories, MCP servers and your Claude Code sign in. The browser receives only what the page shows.
- The server listens on a Unix socket that only you can open. There is no network port on the host: the SSH forward is the way in.
- pitwall makes no network requests of its own and has no telemetry. The traffic to the model is Claude Code's, exactly as in a terminal.

## Getting started

Both setups need, on the machine that runs pitwall: Linux or macOS, Node 26 or newer, tmux, make, bash, and Claude Code installed and signed in (`claude -p hi` works in a terminal there).

`make install` runs `npm ci`, then creates `.env` and asks a few questions: `ROOT`, the directory sessions may run in (keep it to directories you trust, see [Projects](#projects)); `PROJECTS`, your favorite directories inside it; whether the browser is local or remote; and, when [pi](#pi) is installed, `DEFAULT_HARNESS`, the harness selected in advance for new sessions. It ends with `make doctor`, which checks each prerequisite and prints the fix for any that fails, and also reports the pi executable the server would use, if any. Run `make config` to answer the questions again later. Do not use `npm ci --omit=optional`: the bundled Claude Code binary is an optional dependency.

### Local: try it on your machine

The easiest way to try pitwall: the server and the browser on the same machine, no SSH.

```
git clone https://github.com/ViBiOh/pitwall && cd pitwall
make install    # answer "local" to the last question
make start
```

`make start` runs the server detached in tmux and prints a login link, `http://127.0.0.1:33063/#login=<one time code>`. Open it in your browser. The `LocalForward` line it also prints is only for a browser on another machine.

In local mode the server listens on `127.0.0.1:33063` (`--port` in `ARGS`) instead of a socket, so any local user of the machine can reach the port: the token still guards it, but prefer the remote setup on a shared host.

### Remote: over SSH

The setup pitwall is made for: the server on a remote host, the browser on your laptop. The laptop needs OpenSSH and a browser.

1. On the remote host, install and start it:

   ```
   git clone https://github.com/ViBiOh/pitwall && cd pitwall
   make install    # answer "remote" to the last question
   make start
   ```

   `make start` waits until the server listens, then prints the forward to add and a login link:

   ```
   laptop ~/.ssh/config:  LocalForward 127.0.0.1:33044 /home/<user>/.local/state/pitwall/tunnel.sock
   http://127.0.0.1:33044/#login=<one time code>
   ```

2. On your laptop, add that `LocalForward` line to the host's entry in `~/.ssh/config`, then connect with `ssh devbox` (or `ssh -fN devbox` for the tunnel alone):

   ```
   Host devbox
     HostName <devbox-host>
     LocalForward 127.0.0.1:33044 /home/<user>/.local/state/pitwall/tunnel.sock
     ExitOnForwardFailure yes
     ServerAliveInterval 30
   ```

   The remote socket path must be absolute. Never add `GatewayPorts` or `-g`.

3. Open the login link in your laptop browser.

### The login link

The link is single use and valid for 10 minutes. The page exchanges it for a long lived token kept in `localStorage`, so every tab and every restart of the server after that works without a new link. Another browser needs its own: run `make url`. Once signed in, you can install the page as an app from the browser, see [As an app](#using-the-page); it shares the browser's sign in, so it needs no new link.

## Daily use

| Command | What it does |
| --- | --- |
| `make status` | Whether the server runs, its pid, socket and log, and how to attach, stop or kill it |
| `make url` | A new login link |
| `make logs` | The server log (`LAST=50` for more lines, `FOLLOW=1` to follow) |
| `make attach` | The tmux pane of the server. Detach with Ctrl-b d |
| `make stop` | SIGTERM, up to `WAIT` seconds (30), then SIGKILL |
| `make restart` | Stop, then start. Needed after changing `.env` or the environment |
| `make doctor` | Check the prerequisites and settings |
| `make config` | Change `ROOT`, `PROJECTS`, local or remote and, when pi is installed, `DEFAULT_HARNESS` |
| `make help` | Every command and setting |

The server runs in a tmux server of its own, `pw-<SESSION>`, so a plain `tmux ls` does not list it (`tmux -L pw-pitwall ls` does). It never reads your `~/.tmux.conf`, and `make` only touches a tmux server tagged with this checkout, or a process whose pid file fully matches.

### Using the page

- **Sessions:** New session starts one in a project, the sidebar resumes past ones. Sessions keep running when the tab is closed. When the server restarts, it resumes the live sessions with their mode, model and cost, but not a running turn, pending approvals, queued messages or background tasks; `--no-restore` in `ARGS` turns this off.
- **Sidebar:** sessions are grouped by project, each card with its model, mode, branch, context, cost and turns. Click a project to fold it, its heading then counts its sessions by state. Drag the right edge to resize the sidebar.
- **Plan limits:** with a claude.ai subscription, the sidebar shows under New the 5 hour and weekly limits of the account, each with its use and the time left before it resets, plus a model's weekly limit when it would block first. Hover them for the reset times and every model limit. They are read again after each turn of any session; an API key, Bedrock or Vertex login shows nothing. They come from an experimental SDK request, which a later SDK may drop.
- **Rename and fork:** the pencil renames a session, here and in `claude --resume`. The branch button on one of Claude's answers forks the conversation up to that answer into a new session, in the same directory.
- **Cleanup:** archive (hidden, kept on disk) or delete past sessions, one by one or in bulk by age and project. Bulk cleanup shows a count first and skips sessions open here or modified in the last 2 minutes. A delete removes the transcript from the Claude Code projects directory, or the pi session file.
- **Model, effort and mode:** the header selects switch them for the session. A session starts on `EFFORT` when set, else `effortLevel` from the Claude Code settings, else `medium`; a level set with `/effort` in a message is not shown. The bar next to the cost shows the context in use, and a Compact button appears past 70% when autocompact is off.
- **Composer:** `/` lists the session's skills and custom commands, Up in an empty box recalls earlier messages, and a message starting with `!` runs as a shell command on the host. The terminal button on a shell code block of an answer puts it in the box as a `!` command, without sending it.
- **Queued messages:** a message sent while Claude works is marked Queued until Claude reads it. Send now makes the running turn give way to it, along with every other queued message: running commands and subagents move to the background, a reply being written stops, and a pending approval is cancelled. A message behind a `!` command waits for that command, and pi sessions have no Send now.
- **Images and files:** paste, drop or attach up to 4 images and 4 text files (JSON, YAML, TOML, CSV, Markdown, plain text) per message.
- **Background work:** a session with subagents, shells or monitors running shows a pill; click it to list and stop them. Subagent progress lines come from extra model calls (`agentProgressSummaries`) that count against your usage.
- **Approvals and notifications:** requests appear in a card above the composer. The bell enables browser notifications, and the tab title and favicon flag sessions that need you.
- **As an app:** install the page from the browser (the install button in Chrome or Edge, File > Add to Dock in Safari) for a window of its own. The app is tied to its address, so keep the forward on the same laptop port.
- **Themes:** the picker at the bottom of the sidebar has Default (follows the system), Catppuccin Mocha and Latte, JARVIS, Christmas, Halloween, Nord and Shell. To add one, see [CONTRIBUTING.md](CONTRIBUTING.md).

| Keys              | Action                                                 |
| ----------------- | ------------------------------------------------------ |
| Enter             | Send (queued while Claude is working)                  |
| Shift+Enter       | New line                                               |
| Cmd+Enter         | Send now, with every queued message (Ctrl+Enter too)   |
| Esc               | Interrupt Claude, or close the open panel              |
| Cmd+Enter         | Allow once, while a request waits (Ctrl+Enter too)     |
| Alt+S             | Allow for the session, while a request waits           |
| Alt+D             | Deny, while a request waits                            |
| Alt+N             | New session: choose its project, the current one first |
| Alt+Shift+N       | New session in the current or last used project        |
| Cmd+T, or Ctrl+T  | New session: choose its project, in the installed app  |
| Alt+L             | Show or hide the activity panel                        |
| Alt+Up / Alt+Down | Previous or next session                               |
| Alt+K, or Cmd+K   | Go to any session by title or project                  |
| Cmd+W, or Ctrl+W  | Close the session on screen, in the installed app      |
| Cmd+D, or Ctrl+D  | Delete the session on screen, in the installed app     |
| Up / Down         | In an empty message box: earlier messages              |
| Ctrl+V or Cmd+V   | Paste an image or a file into the message              |
| /                 | Focus the message box                                  |
| ?                 | Show the shortcuts                                     |

On macOS the Alt key is Option. Cmd+T, Cmd+W and Cmd+D belong to the browser in a tab, and to pitwall only in the installed app.

## Configuration

Settings come from `make VAR=value`, then `.env` in the checkout, then the defaults. Variables of your shell are never read as settings: names like `NAME` and `ROOT` are too common to trust.

`.env` holds one `KEY=VALUE` per line, with `#` comments and optional quotes. It is parsed, never run: a leading `~` is the only thing expanded, and an unknown key is an error that names its line. Paths must be absolute or start with `~`. `PROJECTS` and `ARGS` are split on spaces, so neither can hold a value with a space.

| Key | Meaning | Default |
| --- | --- | --- |
| `ROOT` | Sessions may only run inside this directory | `$HOME` (start warns) |
| `DIR` | The directory offered for new sessions | `ROOT` |
| `PROJECTS` | Favorite directories, separated by spaces | none |
| `MODE` | Default permission mode: `default`, `acceptEdits`, `plan`, `auto` or `dontAsk` | `permissions.defaultMode` from the Claude Code settings, else `auto` |
| `EFFORT` | Default effort level: `low`, `medium`, `high`, `xhigh` or `max` | `effortLevel` from the Claude Code settings, managed ones included, else `medium` |
| `DEFAULT_HARNESS` | Harness selected in advance in the New session dialog: `claude` or `pi`, see [pi](#pi) | none, the dialog asks |
| `NAME` | The server name shown in the UI and in the installed app's name | the host name |
| `SESSION` | Another server next to this one, see [Several servers](#several-hosts-and-servers) | `pitwall` |
| `ARGS` | Any other `pitwall` flags, for example `--url-port 33045`. Visible in `ps`, so never put a secret there | none |
| `ENV_DENY` | Variables no agent gets, separated by commas, on top of the ones always left out | none |

`NODE` (path to node 26 or newer), `WAIT` (seconds for start and stop), `LAST` and `FOLLOW=1` are command line only, for example `make logs LAST=50`. `node bin/pitwall.js --help` lists every server flag that `ARGS` can pass, such as `--port`, `--url-port`, `--allow-bypass`, `--rotate-token`, `--location` or `--debug`.

### Projects

`ROOT` is the boundary: every session directory is resolved with `realpath` and must be inside it, so a symlink cannot lead out. It limits where Claude Code starts, not what it can touch once running: tools read and write wherever your permission mode and rules allow. Every directory you open loads its project settings, hooks, MCP servers and `CLAUDE.md`, exactly as `claude` does in a terminal, and those run with your rights. Only open directories you trust, and keep `ROOT` as small as that allows.

Favorites come first in the new session picker, then the directories of your recent sessions. Besides `PROJECTS`, they are read from `${XDG_CONFIG_HOME:-~/.config}/pitwall/projects`, one path per line, which sessions may not write.

### Permission mode

New sessions start in `MODE` when set, else in the `permissions.defaultMode` of your Claude Code settings, else in `auto`. Escalating modes that only a project settings file asks for are ignored, as in a terminal. `bypassPermissions` needs `--allow-bypass`, otherwise it falls back to `auto` with a warning in the log.

### pi

When a `pi` executable is on the server's `PATH` at start, or given with `--pi-path` in `ARGS` (the server refuses to start when that is not an executable file), new sessions can run on [pi](https://github.com/earendil-works/pi) instead of Claude Code: the New session dialog then asks for the harness of each new session, since a session keeps its harness for its whole life, and the header names it with a chip. `DEFAULT_HARNESS` selects one in advance, which the dialog still lets you change; set to `pi`, the server refuses to start when it finds no `pi` executable. pitwall drives pi through its RPC mode (`pi --mode rpc`) and never installs it. A pi session lists the models of the providers pi is signed in to, and offers the thinking levels the current model takes, `off` and `minimal` included. It has no permission modes and no fork. Its MCP panel lists the servers of pi's built in MCP, reconnects them and signs in to them, by running pi's own `/mcp` commands out of sight; it cannot enable, disable or sign out of a server, which `/mcp logout <server>` does from the composer. `/compact` (with optional instructions) runs pi's own compaction between runs, and the Compact button shows when pi's auto compaction is off. Past pi sessions are read from pi's session files (`~/.pi/agent/sessions` by default) and listed with the Claude Code ones, with a pi chip: they open, resume, rename, archive and delete like the others. pi has no archive, so pitwall keeps the archived ids in `pi-archived.json` in its state directory; a delete removes the session file, and renaming a closed session starts pi for that one command. Images open like Claude's, in past and running pi sessions. A live pi session is restored after a restart from pi's session file, through `--session-id`. A dialog that a pi extension opens (select, confirm, input, editor) shows as a question card, and your answer goes back to the extension. Background runs of the [pi-subagents](https://github.com/nicobailon/pi-subagents) extension show in the tasks popover like Claude's background tasks, where Stop ends them, and a message an extension displays (such as the report of a finished subagent) shows as a notice.

### Environment

The server is started from your shell inside tmux, so it gets your whole environment (`BROWSER`, `ANTHROPIC_API_KEY`, proxies, `SSH_AUTH_SOCK`) without any of it appearing in a process argument list. The variables a parent Claude Code injects, tmux's own and those in `ENV_DENY` are removed. Values are read when the server starts: run `make restart` after a change.

## Several hosts and servers

Each remote host runs its own server. Give each one a name, and its own laptop port when the same laptop connects to both:

```
# .env on devbox
NAME=devbox

# .env on buildbox
NAME=buildbox
ARGS="--url-port 33045"
```

```
Host devbox
  HostName <devbox-host>
  LocalForward 127.0.0.1:33044 /home/<user>/.local/state/pitwall/tunnel.sock
Host buildbox
  HostName <buildbox-host>
  LocalForward 127.0.0.1:33045 /home/<user>/.local/state/pitwall/tunnel.sock
```

Each origin keeps its own token, so `http://127.0.0.1:33044` and `http://127.0.0.1:33045` never meet. A [local](#local-try-it-on-your-machine) server on the laptop uses port 33063, so it runs next to them with nothing to change, and MCP sign in is simpler there since the browser and Claude Code share the machine.

A second server on the same host is another `SESSION` (for example `make start SESSION=work`, with the same value on every command). It gets its own tmux server and state directory, so its socket, token and log never mix with the first. The name `default` is reserved.

## Security model

pitwall gives whoever reaches it a Claude Code session with your rights on the host. The design assumes the host and your user account are yours, and defends against everything around them.

**Why there is a token.** The SSH forward ends at `127.0.0.1:33044` on your laptop (the bind address is explicit so a `GatewayPorts` setting cannot open it to the network), which any process on the laptop and any other user of a shared laptop can open, and in `--port` mode any local user of the host can reach the port. The Unix socket is protected by file mode, but the laptop end is not. So every `/api` call needs a 256 bit bearer token, compared in constant time. The token is never a cookie and never in a URL, so web pages you visit and other `localhost` ports cannot ride on it, and the server checks the Host header (DNS rebinding) and the Origin of every non-GET request.

**One time login links.** The link carries a login code, not the token: single use, 10 minutes, 128 bits, at most 20 pending, stored as hashes. The browser posts it to `POST /api/login` (unauthenticated, with the Host and Origin checks, and a throttle on failures: past 10 in a window, wrong codes get 429, while a valid code is always accepted) and receives the token. `--rotate-token` makes a new token and revokes every pending code, so open the newly printed link afterwards, and remove the flag from `ARGS` again or each start rotates it. "Sign out" in the sidebar removes the token from that browser only.

**What the token does not protect against.** Anything that runs as your user on the host can read the token file in the state directory, open the socket, and read `~/.claude`, with or without pitwall. Sessions are told not to: they get SDK deny rules for the whole state directory (token and socket, of every instance), for writes to the config directory (your favorites file) and for any shell command that names either, spelled absolute, with `~/` or with `$HOME/`, and for the commands that mint a login link, and the state directory is added to the sandbox's `denyRead` list. The sandbox itself is never switched on or off by pitwall: the addition combines with your own Claude Code settings, and takes effect when your settings enable the sandbox. Both are defense in depth, not a boundary, because a shell can still build a path another way. The agent can also run `make url` or `make status` and mint a login link, and the rules cannot stop it: they deny `Bash(*pitwall.sh*)` and `Bash(*bin/pitwall.js*)`, but a rule on `make` would break every project that has a Makefile. Treat the model, and any repository it works on, as able to get the token.

Also:

- The Unix socket has mode 0600 and is created under a restrictive umask, so it is never open to others, even for an instant. The state directory must be a real directory owned by you, not a symbolic link, and is created and kept at 0700, as is every directory the server creates above it. With a custom `--socket` the parent directory is never changed, and it is refused when group or world writable unless sticky. TCP mode (`--port`) binds 127.0.0.1 only: prefer the socket on shared hosts.
- The page, its scripts, styles and icons, and the web app manifest are served without the token, because browsers fetch them without it. The manifest holds the server name (`NAME`, the host name by default) and whether the server is local or remote, so whoever reaches the socket or the forwarded port can read both: set `NAME` to a neutral label if the host name is private.
- Model, tool and file output is untrusted: the UI builds DOM nodes only, with a strict CSP and Trusted Types, and links must be http or https. A link whose text differs from its address shows the host it goes to.
- pi sessions get none of the protections above that come from Claude Code: no approvals in the page, no deny rules for the state directory, the config directory or the login commands, and no sandbox `denyRead`. pi runs its tools with your rights, under pi's own settings and extensions only, so a pi session can read the token file. Only pick pi in directories you trust as much as a terminal running pi. It gets the same environment as Claude Code, and its stderr is kept in the trace and, with `--debug`, logged after redaction.
- Approvals are never given by the server: modes and rules stay Claude Code's business. "Always allow" only ever creates a session scoped rule and never writes your settings files. A request too large to display in full is denied with a notice rather than shown truncated.
- A message that starts with `!` runs as you, directly, like a command in a terminal, outside Claude Code's permission modes, deny rules (including the ones above that protect the state directory), hooks and sandbox. It runs without a terminal and in a process group of its own, which a timeout (2 minutes) or Stop kills. Its output goes to Claude and into the Claude Code transcript, with the token and secret looking values redacted; the command and output are never written to the server log or the trace.
- Limits apply everywhere: 1 MiB bodies (about 34 MiB on the two routes that take images and files), 16 sessions, 8 streams (a ninth is refused with 429, no open one is dropped), bounded event logs, history and input queues.
- Images (up to 4 per message, 5 MiB each, PNG, JPEG, GIF or WebP) are checked by type, canonical base64 and file signature before they reach Claude Code. The server keeps them in memory only. Claude Code itself stores the image data in its transcript under `~/.claude/projects`, as in a terminal, and viewing a sent image reads it back from there and checks it again like an upload.
- Files (up to 4 per message, 256 KiB each, `.json`, `.yaml`, `.yml`, `.toml`, `.csv`, `.md` or `.txt`) are checked for their name, size and the absence of NUL characters, not for their syntax. Claude Code gets each one as a text block framed by `<attached-file>` and stores it in its transcript like the rest of the message.
- When auto mode cannot review a call, Claude Code denies it and, in a headless session, never asks. The server asks you instead, but only for the two exact messages Claude Code uses for that case. If you allow it, exactly that call (same tool, same input, same agent) is let through once, for 2 minutes at most, and not after a mode change. Any other denial, including a safety monitor block, stays denied.
- The token, login codes, prompts, tool input and output are never logged, except Claude Code stderr and error stacks with `--debug`, and values of environment variables whose names look secret, and common token shapes, are redacted from those. Control and bidirectional characters in a log line are escaped, so a message cannot forge a line or drive your terminal. The log (`pitwall.log`, mode 0600, opened without following symlinks, rotated at 2 MiB with 2 older files) is found with `make logs`.
- Each session keeps a bounded trace, sent only to a client that opts in with `trace=1`. It holds message types and counts, tool names and their permission decisions, the outcome and exit code of permission hooks, and server errors. It holds no prompts, outputs, tool input or denial reasons. Claude Code stderr is kept in it, clipped, so it can contain paths and fragments of commands.
- Known gap: Claude can edit your Claude Code user settings file when your permission mode lets it edit files, exactly as in a terminal. That file holds your hooks and default mode. If you do not want that, add deny rules for Edit and Write on it to your own permission rules.
- An uncaught exception is logged, the server closes and the socket is removed, and the process exits with 1.

Report a vulnerability as described in [SECURITY.md](SECURITY.md).

## MCP servers and sign in

The MCP button in a session's header opens the panel for that session's MCP servers, from every settings source Claude Code reads. It shows each server's status, origin, tool count and error, and offers Reconnect, Enable and Disable. A remote (HTTP or SSE) server that is signed in also offers Sign out, which clears the tokens Claude Code keeps for it and reconnects it, so it asks for a new sign in: use it to sign in again with another account or new scopes. The page never receives a server's command, URL, headers or environment.

For a server that needs sign in, the panel offers Sign in:

<p align="center"><img src="docs/assets/mcp-sign-in.svg" alt="Animated sequence of an MCP sign in: the pitwall tab asks pitwall through the SSH tunnel, pitwall asks Claude Code to start the OAuth flow, Claude Code returns the authorization address and listens on a localhost callback on the host, pitwall runs xdg-open, the workspace opener forwards the page to your laptop browser, you approve, the provider redirects to the localhost callback, the workspace forwards it back to Claude Code, which trades the code for tokens and keeps them, and the panel shows the server connected." width="100%"></p>

1. It opens the authorization page with the host's browser opener (`$BROWSER`, `xdg-open` or `open`). When that opener reaches your laptop and forwards local callbacks, sign in finishes there with nothing to paste. `--no-host-browser` skips this, and the panel links the page instead.
2. After you approve, the browser ends on a `localhost` address that does not load, because Claude Code listens for it on the host. Copy that whole address.
3. Paste it into the panel. The server accepts it only when it belongs to the pending sign in (same address, matching state, within 5 minutes) and hands it to Claude Code once.

When Claude Code cannot start a sign in this way, the panel shows the terminal steps instead: run `claude` on the host, type `/mcp`, pick the server, choose Authenticate, then press Reconnect in the panel.

## Troubleshooting

- **No login link, or "Link expired or already used":** run `make url`. Open the link in the browser that has the SSH forward, on the laptop port it names.
- **"pitwall is already running":** another server holds the socket. Stop it first, or give the second one its own `SESSION`.
- **`channel 1: open failed: connect failed` floods a terminal:** the page retries through that terminal's tunnel while the server is down. The lines stop once the server is back.
- **A Claude Code sign in does not open a browser on the laptop:** the server keeps the environment of the shell that started it, so a forwarded browser opener or `SSH_AUTH_SOCK` from a newer SSH session is missing. Run `make restart` from the current one.
- **Tools fail with sandbox errors:** your Claude Code settings enable a sandbox the host cannot run, which fails in a terminal too. Fix it with Claude Code's own `sandbox` settings.
- **`make doctor` fails on the sign in:** run `claude` once on the host and sign in, or set `ANTHROPIC_API_KEY` in the environment you start the server from.
- **"tmux server ... was not started by pitwall":** a tmux server with that name exists without our tag, or belongs to another checkout. Use another `SESSION`, or stop it with `tmux -L <name> kill-server` if it is yours.
- **"Socket path is longer than N bytes":** a Unix socket path is limited to 103 bytes on macOS and 107 on Linux. Use a shorter `SESSION`, `XDG_STATE_HOME` or `--socket`.
- **Started inside Claude Code:** some variables are stripped. Start it from a plain terminal.
- **A session stays on "Waiting for your answer":** an approval is pending. Check other tabs and sessions.
- **No tmux:** run `node bin/pitwall.js` in a terminal with the flags you need, and `node bin/pitwall.js url` for the login link.

## Development

`make check` (or `npm run check`) runs format, lint, shell lint, typecheck and tests. Tests use `node --test` with a fake agent and never call the real SDK. See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/protocol.md](docs/protocol.md) for the wire protocol.

## License and affiliation

pitwall is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic. The MIT license in [LICENSE](LICENSE) covers the code of this repository only, except `src/web/js/vendor/prism.js`, which is [Prism](https://prismjs.com) under its own MIT license, kept at the top of the file. Claude Code and the Claude Agent SDK, which pitwall installs as a dependency, are Anthropic's, under Anthropic's own terms.
