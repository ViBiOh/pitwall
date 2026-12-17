<p align="center"><img src="docs/assets/hero.svg" alt="pitwall: two agent cars race past the pit wall while the crew calls the strategy" width="100%"></p>

**The server is the track, your agents are the drivers, you call the box.** A web UI for Claude Code on remote hosts.

pitwall runs on a remote host (a dev box, a VM, a server) next to your code, and you use it from your laptop's browser through an SSH tunnel. Sessions run on the host with its files, tools, MCP servers and credentials, keep going when you close the tab, and can be resumed later. It is built on the Claude Agent SDK.

- Several sessions at once, across the projects under one root, with resume, archive and cleanup of past sessions.
- Approvals in the page: allow once, deny with feedback, or allow for the session. Questions and plans have their own cards.
- A panel for each session's MCP servers (status, reconnect, enable, sign in), skills and custom commands after `/`, background tasks, and images and text files (JSON, YAML, TOML, CSV, Markdown, plain text) in messages.
- Code coloured by language (bash, Python, JavaScript, TypeScript, Go, JSON, YAML, SQL, diff) in replies, commands, edits and your own messages, in every theme.
- No build step, no database, no account: one Node process and files in your state directory.

<p align="center"><img src="docs/assets/screenshot.svg" alt="The pitwall page with made up data. The sidebar lists sessions as cards grouped by project, each with its status, model, mode, branch, context use, cost and turns: one session needs an answer and shakes, one is running, one finished while unread and shows in bold. The header holds the model, effort and permission mode selects. The open session shows its file reads, an edit, a review subagent and a test run that finished in the background, and a question from Claude with three options above the composer." width="100%"></p>

## How it works

<p align="center"><img src="docs/assets/architecture.svg" alt="The browser on your laptop opens 127.0.0.1:33044, which ssh forwards through the SSH tunnel to a Unix socket with mode 0600 on the remote host. pitwall, one Node process, checks every request and drives Claude Code sessions through the Claude Agent SDK. The sessions use your repositories, tools, hooks, MCP servers and settings on the host, and reach the Anthropic API as Claude Code does in a terminal." width="100%"></p>

- Everything runs on the host: Claude Code, its tools, your repositories, MCP servers and your Claude Code sign in. The browser receives only what the page shows: messages, tool output, diffs and status.
- The server listens on a Unix socket that only you can open. There is no network port on the host. The SSH forward is the way in.
- pitwall makes no network requests of its own and has no telemetry. The traffic to the model is Claude Code's, exactly as in a terminal on the host.

## Getting started

Prerequisites:

- On the remote host: Linux or macOS, Node 26 or newer, tmux, make, bash, and Claude Code installed and signed in (`claude -p hi` works in a terminal there).
- On your laptop: OpenSSH and any modern browser.

1. Clone it on the remote host and install:

   ```
   git clone https://github.com/ViBiOh/pitwall && cd pitwall
   make install
   ```

   `make install` runs `npm ci`, then `make init` (creates `.env` from `.env.example`, every line commented out, and keeps an existing `.env`), then `make doctor`. When it creates `.env` in a terminal, it asks the questions of `make config` in between (see step 3). Do not use `--omit=optional`: the bundled Claude Code binary is an optional dependency.

2. Check the host. `make doctor` lists each prerequisite with a check mark or a cross and the fix, and exits with 1 when one fails:

   ```
   ✓ node v26.1.0
   ✓ tmux /usr/bin/tmux
   ✓ dependencies installed in node_modules
   ✓ Claude Code binary claude-agent-sdk-linux-x64
   ✓ Claude Code sign in: .credentials.json in /home/<user>/.claude
   ✓ SESSION pitwall (tmux server pw-pitwall)
   ✓ state directory /home/<user>/.local/state/pitwall does not exist yet, the server creates it with mode 0700
   ✓ socket path is 42 of 107 bytes
   ✓ tmux server pw-pitwall is not running
   ✓ .env parses
   ✓ ROOT /home/<user>
   ! ROOT is your home directory; narrow ROOT in .env
   ✓ DIR /home/<user>
   ✓ PROJECTS 0 directories
   ✓ the server accepts these settings
   doctor: all checks passed
   ```

   A `!` line is advice, not a failure. On a terminal the check marks are green, and the failures and advice are red and yellow, unless `NO_COLOR` is set or `TERM` is `dumb`. The sign in check looks at what exists (a credentials file, the macOS keychain item, `ANTHROPIC_API_KEY`) and never calls the model, so it can only say "could not verify" when it finds none of them but a `claude` binary exists. A non empty `apiKeyHelper` in the Claude Code settings also gets a `!` line, because it is a command that doctor does not run. The last check asks the server itself to validate the settings (`node bin/pitwall.js status` with the flags `make start` would pass), which catches a `DIR` outside `ROOT`, a bad `MODE`, bad `ENV_DENY` names or an unknown flag in `ARGS`; it starts no server and mints no login link.

3. Configure it. `make config` asks three questions and saves the answers in `.env`, keeping every other line: `ROOT`, the directory sessions may run in; `PROJECTS`, favorite directories inside it; and whether the browser is on another machine, reached through SSH (remote, the socket), or on this one (local, which puts `--port` in `ARGS`). Enter keeps the value shown, `-` empties `PROJECTS`, and an answer it refuses is asked again. Every key is optional, see [Configuration](#configuration), and `.env` can be edited by hand too.

4. Start it. The server runs detached in tmux. `make start` waits until it listens, then prints how to reach it:

   ```
   make start
   ```

   ```
   laptop ~/.ssh/config:  LocalForward 127.0.0.1:33044 /home/<user>/.local/state/pitwall/tunnel.sock
   http://127.0.0.1:33044/#login=<one time code>
   running in tmux server 'pw-pitwall' (it is not in "tmux ls"; use "tmux -L pw-pitwall ls")
   make attach · make stop · make status
   ```

5. On your laptop, add that `LocalForward` line to a `Host` entry in `~/.ssh/config`, then connect:

   ```
   Host devbox
     HostName <devbox-host>
     LocalForward 127.0.0.1:33044 /home/<user>/.local/state/pitwall/tunnel.sock
     ExitOnForwardFailure yes
     ServerAliveInterval 30
   ```

   ```
   ssh devbox            # or: ssh -fN devbox
   ```

   The remote socket path must be absolute. Never add `GatewayPorts` or `-g`.

6. Open the login link in your laptop browser. It is single use and valid for 10 minutes. The page exchanges it for a long lived token that it keeps in `localStorage`, removes the code from the address bar, and every tab and every restart of the server after that works without a new link. Another browser needs its own link: run `make url` on the host. `make url` and `make start` both mint a new one.

## Daily use

| Command | What it does |
| --- | --- |
| `make status` | Whether the server runs, its pid, tmux server, socket and log, and the commands to attach, stop and force kill it |
| `make url` | A new login link |
| `make logs` | The server log (`LAST=50` for more lines, `FOLLOW=1` to follow) |
| `make attach` | The tmux pane of the server. Detach with Ctrl-b d |
| `make stop` | SIGTERM to the server, up to `WAIT` seconds (30) for it to exit, then SIGKILL, then the tmux server goes away |
| `make restart` | Stop, then start. Needed after changing `.env` or the environment, which are read when the server starts |
| `make doctor` | The checks of step 2 |
| `make config` | The questions of step 3, to change `ROOT`, `PROJECTS` and remote or local at any time |
| `make help` | Every command and setting |

`make status` looks like this:

```
pitwall is running
  pid     48213
  tmux    server 'pw-pitwall', session 'pitwall' (tmux -L pw-pitwall; a plain "tmux ls" does not list it)
  tag     ours
  attach  tmux -L pw-pitwall attach -t pitwall    (or make attach)
  socket  /home/<user>/.local/state/pitwall/tunnel.sock
  log     /home/<user>/.local/state/pitwall/pitwall.log
  stop    make stop
  kill    kill -9 48213; tmux -L pw-pitwall kill-server
```

It always exits with 0. `scripts/pitwall.sh status --check` exits with 0 when the server runs and 3 when it does not.

The server lives in a tmux server of its own, named `pw-<SESSION>`, so a plain `tmux ls` does not list it. The tmux session is tagged with the checkout and the `SESSION` that started it, and start, stop, restart and attach refuse to touch a tmux server that does not carry that tag. When tmux has no session any more, `make stop` falls back to the pid file in the state directory. The file records the pid, when the process started, the path of this checkout's `bin/pitwall.js` and the instance, and a process is only signalled when all four match, so a stale file or a reused pid is ignored. That tmux server never reads your `~/.tmux.conf`, so plugins such as tmux-resurrect or tmux-continuum cannot restore a saved session over the server, and `make attach` gives a plain tmux with its default key bindings. `make status` and `make start` check that the pane runs the server the pid file names: when something else holds the pane, status says the server is not running and start replaces the pane. The server writes its pid file once it listens, so while it boots `make status` says it is starting, and a second `make start` waits for it (up to `WAIT` seconds) instead of replacing it.

Using the page:

- **Sessions:** start one with New session, or resume a past session of a project from the sidebar. A new session starts as soon as its project is picked; it stays out of the sidebar until its first message, and closes when you leave it before that, or 10 minutes after no tab shows it. Sessions keep running when the tab is closed, until the server stops. When it starts again, it resumes the sessions that were live, with their mode, model, effort and cost so far, from `live-sessions.json` in the state directory. A turn that was running, pending approvals, queued messages, background tasks and jobs that `!` commands left in the background do not survive the stop, and a session that cannot be resumed is skipped with a warning in the log. A restored session that fails once started (a sign in or network problem) stays in the list and is tried again at the next start. Closing a session removes it from that list, and `--no-restore` in `ARGS` starts with none. In the sidebar, a live session's card shows its model, mode, branch, context, cost and turns, and a past session's card its branch. Within a project, live sessions are ordered by the end of their last turn. Click a project's name to fold it: its heading then shows a dot per state of its live sessions (waiting for approval, failed, working, working in the background, unread), with a count, and the project unfolds by itself when one of them starts waiting for an approval. Folded projects are kept in this browser and follow other open tabs. Drag the right edge of the sidebar to resize it between 200 and 480 pixels, or focus that edge with Tab and use Left and Right; a double click restores the default width, and the width is kept in this browser.
- **Rename:** the pencil next to a session's title, or Rename in the menu of its card, renames it here and in `claude --resume`. Enter saves, Escape cancels.
- **Fork:** the branch button that shows on hover next to Copy on one of Claude's answers copies the conversation up to that answer into a new session titled after the source with "(fork)", then resumes and opens it. The source session is left as it was, live or not. Both share the same directory: files are not copied.
- **Cleanup:** a past session can be archived (hidden, kept on disk) or deleted for good, one by one or in bulk by age and project. Bulk cleanup shows a count first and skips sessions that are open here or modified in the last 2 minutes, since they may be open in a terminal. Deleting one of those asks you to confirm. A delete removes the transcript from the Claude Code projects directory.
- **Modes:** the mode selector shows the mode in effect, as reported by Claude Code.
- **Model, effort and context:** the model selector shows the model of the session and switches it among those Claude Code offers, from the moment the session starts or resumes. A new session can switch them before its first message, once Claude Code has listed its models, a second or two after it starts. Next to it, the effort selector sets how hard Claude thinks, among the levels that model takes; it is hidden for a model without levels. A session starts on `--effort` (`EFFORT`) when given, else on `effortLevel` from the Claude Code settings, else `medium`. Managed settings win over your own, so `EFFORT` is the way around a level your organization imposes there. Claude Code does not tell an SDK host the level in use, so the selector shows the level picked in pitwall (or reported at start where Claude Code does), lowered to the highest one the model takes, not one set with `/effort` in a message. The bar next to the cost fills with the context in use; hover it for the percentage and token counts. When autocompact is off in Claude Code, a Compact button appears next to it once the bar turns yellow (70%), and asks before it compacts.
- **Skills:** start a message with `/` in a live session, a new one included before its first message, to pick one of its skills or custom commands. The list narrows as you type; Up and Down move, Tab or Enter fills in the name, Esc closes the list.
- **Earlier messages:** in an empty message box, Up brings back your last message in the session, ready to edit and send again, and Up again goes further back; Down comes forward, back to an empty box. Editing a recalled message makes it yours: the arrows then move the caret.
- **Commands from answers:** a `bash`, `sh`, `shell` or `zsh` code block in one of Claude's answers shows a terminal button on hover next to its Copy, once the block is complete. It puts the script in the message box as a `!` command, in place of what the box held, and sends nothing: read it, edit it if needed, then send it to run it.
- **Go to session:** Alt+K (or Cmd+K on macOS) searches every project for a session by words of its title or project, live sessions first, then past ones as far as the sidebar has loaded them (all projects, or the one its filter shows). Up and Down move, Enter opens, Esc closes.
- **Images and files:** paste, drop or attach up to 4 images and 4 text files (JSON, YAML, TOML, CSV, Markdown, plain text) per message. Click an image of a sent message to view it.
- **Background work:** a session with background tasks (subagents, shells, monitors) shows as running in the background while idle. Click that pill to list the tasks, and stop one with its stop button. The progress lines of subagents come from extra model calls that Claude Code makes (`agentProgressSummaries`), which count against your usage.
- **Approvals:** requests appear in a card above the composer.
- **Notifications:** the bell asks for browser notification permission. The tab title and favicon also flag sessions that need you.
- **As an app:** install the page from the install button in the address bar (Chrome, Edge) or with File > Add to Dock (Safari) to get a window of its own, with a dock icon, out of the browser's tabs. It shares the browser's sign in, so no new login link is needed. The app is tied to its address, so keep the forward on the same laptop port. It is named `pitwall · <NAME>` and its icon carries the laptop or server badge of the sidebar, so the apps of several servers stand apart in the dock and the window switcher; after a change of `NAME` or `--location`, Chrome and Edge update an installed app once you accept, and Safari needs the app added again. A tab works just as well.
- **Themes:** the picker at the bottom of the sidebar, next to the connection status, switches between Default (follows the system light or dark setting), Catppuccin Mocha and Catppuccin Latte (the dark and light palettes of catppuccin.com in a cat café called Purrwall, with a cat in a latte, paw prints across the page, and a cat that answers when a prompt says meow), JARVIS (a dark cyan HUD that answers when a prompt mentions Jarvis), Christmas (falling snow, and Santa answers when a prompt mentions him), Halloween (pumpkins and bats, and a ghost that answers when a prompt mentions one), Nord (the arctic palette of nordtheme.com under a drifting aurora, with an arctic fox, and the northern lights answer when a prompt mentions the aurora) and Shell (a green phosphor CRT whose hermit crab lives in a monitor, and answers to sudo). A theme with a name of its own (JARVIS, Santa, Purrwall) also shows it in the tab title instead of the host name. The choice is kept in this browser and follows other open tabs. Animations stop when the system asks for reduced motion. To add a theme, see CONTRIBUTING.md.

| Keys              | Action                                                 |
| ----------------- | ------------------------------------------------------ |
| Enter             | Send (queued while Claude is working)                  |
| Shift+Enter       | New line                                               |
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

On macOS the Alt key is Option. In the message box the Alt shortcuts that would cost typed text (new session, activity panel) only act while it is empty, and Cmd+Enter and Alt+S do nothing when the request offers no such choice. Cmd+T (Ctrl+T elsewhere) opens the project picker in the installed app only, and opens a new tab in a browser tab. Cmd+W (Ctrl+W elsewhere) only belongs to pitwall in the installed app, where it asks first while Claude is working; with no live session on screen it closes the window, and in a browser tab it always closes the tab. Cmd+D (Ctrl+D elsewhere), also in the installed app only, asks to delete the session on screen and closes it first when it is live.

## Configuration

Settings come from `make VAR=value` on the command line, then from `.env` in the checkout, then from the defaults. Variables of your shell are never read: names like `NAME` and `ROOT` are too common to trust. `.env` has one `KEY=VALUE` per line, `#` comments on lines of their own, and optional quotes. It is parsed, never run: a `$` or a backtick is plain text, a leading `~` in a path is the only thing replaced (by `$HOME`), and an unknown key is an error that names its line. `start`, `restart`, `stop`, `url` and `config` refuse a `.env` with such an error, so `stop` never acts on another instance because a `SESSION` line was skipped; `status`, `logs`, `attach` and `doctor` still run, skip the lines with a problem and say so, so a typo never keeps you from looking at a running server. `PROJECTS` and `ARGS` are split on spaces and take no quoting inside the value: a path with a space cannot be written in `PROJECTS`, and an `ARGS` word cannot hold a space (quotes around the whole value are only for `.env`). `DIR`, `ROOT` and `PROJECTS` take absolute paths or paths that start with `~`. A relative path is refused, because the server does not run in the directory where you ran make. The script needs `HOME` set to expand `~` and to find the state directory, and stops with "HOME is not set" otherwise, where the server alone falls back to the home directory of the account when `HOME` is empty.

| Key | Meaning | Default |
| --- | --- | --- |
| `ROOT` | Sessions may only run inside this directory | `$HOME` (start warns) |
| `DIR` | The directory offered for new sessions | `ROOT` |
| `PROJECTS` | Favorite directories, separated by spaces | none |
| `MODE` | Default permission mode: `default`, `acceptEdits`, `plan`, `auto` or `dontAsk` | `permissions.defaultMode` from the Claude Code settings, else `auto` |
| `EFFORT` | Default effort level: `low`, `medium`, `high`, `xhigh` or `max` | `effortLevel` from the Claude Code settings, else `medium` |
| `NAME` | The server name shown in the UI and in the installed app's name, to tell tabs and apps apart | the host name |
| `SESSION` | Another server next to this one, see [Several servers](#several-hosts-and-servers) | `pitwall` |
| `ARGS` | Any other `pitwall` flags, for example `--url-port 33045`. Visible in `ps`, so never put a secret there | none |
| `ENV_DENY` | Variables Claude Code never gets, separated by commas, on top of the ones always left out | none |

`NODE` (path to node 26 or newer), `WAIT` (seconds for start and stop, default 30), `LAST` and `FOLLOW=1` (for `make logs`) are not `.env` keys: give them on the command line, for example `make logs LAST=50`. `make` passes a value exactly as typed, so a `$` or a backtick needs no escape. The Makefile only calls `scripts/pitwall.sh`, which holds all the logic and takes the same settings as options (`scripts/pitwall.sh start --name devbox --root ~/code`) or as `PW_NAME`, `PW_ROOT` and so on.

`node bin/pitwall.js --help` lists every flag the server takes, and `ARGS` passes them on. The ones that matter most: `--root`, `--cwd`, `--project`, `--name`, `--instance`, `--socket` or `--port`, `--url-port`, `--permission-mode`, `--allow-bypass`, `--effort`, `--rotate-token`, `--env-deny`, `--location`, `--no-restore` and `--debug`. The sidebar shows a server icon next to the server name when the server is remote and a laptop when it is local: remote when it was started over SSH or runs on another operating system than the browser, which `--location local` or `--location remote` overrides. The installed app's icon gets the same badge only when the server knows its location, that is when it was started over SSH or with `--location`. `node bin/pitwall.js status`, `url` and `logfile` print where the server listens, a new login link, and its log path, as `make status`, `make url` and `make logs` do.

**Projects.** One server runs sessions in many directories. `ROOT` is the boundary: every session directory is resolved with `realpath` and must be inside it, so a symlink cannot lead out. It applies to new sessions, to the directories offered, to past sessions in the sidebar and to resuming. It limits where Claude Code starts, not what it can touch once running: tools read and write wherever your permission mode and rules allow. Every directory you open loads its project settings, hooks, MCP servers and `CLAUDE.md`, exactly as `claude` does in a terminal there, and those run with your rights. Only open directories you trust, and keep `ROOT` as small as that allows.

Favorites come first in the new session picker, then the directories of your recent sessions. Typing in the picker filters them by name or path, Up and Down move through the matches and Enter starts the highlighted one; a path starting with `/` or `~` is started as typed. Besides `PROJECTS` they are read from `${XDG_CONFIG_HOME:-~/.config}/pitwall/projects`, one absolute or `~/` path per line with `#` comments. An entry that is missing, not a directory or outside the root is skipped with a warning in the log. Sessions are denied writes to that file.

**Default permission mode.** New sessions start in `--permission-mode` (`MODE`) when given. Otherwise they start in the `permissions.defaultMode` of your Claude Code settings, and in `auto` when none is set or the settings cannot be read. Escalating modes (`auto`, `acceptEdits`, `bypassPermissions`) that only a project settings file asks for are ignored, as in a terminal. `bypassPermissions` needs `--allow-bypass`: without it, a setting that asks for it logs a warning and falls back to `auto`.

**Environment.** The server is started from your shell inside tmux, so it gets your whole environment (`BROWSER`, `ANTHROPIC_API_KEY`, proxies, `SSH_AUTH_SOCK`) without any of it appearing in a process argument list, where other users could read it with `ps`. That includes variables named like a setting (`NAME`, `ROOT`, `NODE`, `PROJECTS`): the script never reads them as settings, but the server and Claude Code get them with the value you exported. The variables a parent Claude Code injects and tmux's own `TMUX` and `TMUX_PANE` are removed, and so is everything in `ENV_DENY`. Values are read when the server starts.

## Several hosts and servers

Each remote host runs its own server. Give each one a name, and its own port on the laptop when the same laptop connects to both:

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

Open `http://127.0.0.1:33044` and `http://127.0.0.1:33045` in your browser: each origin keeps its own token, so the two never meet.

The laptop can run a server of its own next to them, for sessions on its own files. Answer `local` to `make config` on the laptop: the server then listens on `127.0.0.1` instead of a socket, and its browser opens it without SSH. `make config` offers port 33063 for it, so the remote host keeps the default 33044 and its forward, with nothing to change there. Each one is a tab, with its host name in the title and the sidebar, so one browser drives the laptop and the remote host side by side. MCP sign in is simpler on the laptop server: the browser and Claude Code are on the same machine, so the callback reaches Claude Code with nothing to paste.

A second server on the same host is another `SESSION` (for example `make start SESSION=work`, then `make stop SESSION=work`, with the same value on every command). It gets its own tmux server and a state directory of its own (`instances/<SESSION>` under the default one), so its socket, token and log never mix with the first. `make start` prints the exact `LocalForward` line for each. The name `default` is reserved: it is what tmux calls its own server.

## Security model

pitwall gives whoever reaches it a Claude Code session with your rights on the host. The design assumes the host and your user account are yours, and defends against everything around them.

**Why there is a token.** The SSH forward ends at `127.0.0.1:33044` on your laptop (the bind address is explicit so a `GatewayPorts` setting cannot open it to the network), which any process on the laptop and any other user of a shared laptop can open, and in `--port` mode any local user of the host can reach the port. The Unix socket is protected by file mode, but the laptop end is not. So every `/api` call needs a 256 bit bearer token, compared in constant time. The token is never a cookie and never in a URL, so web pages you visit and other `localhost` ports cannot ride on it, and the server checks the Host header (DNS rebinding) and the Origin of every non-GET request.

**One time login links.** The link carries a login code, not the token: single use, 10 minutes, 128 bits, at most 20 pending, stored as hashes. The browser posts it to `POST /api/login` (unauthenticated, with the Host and Origin checks, and a throttle on failures: past 10 in a window, wrong codes get 429, while a valid code is always accepted) and receives the token. A link that is expired or already used shows a page that says to run `make url`. `--rotate-token` makes a new token and revokes every pending code, so open the newly printed link afterwards, and remove the flag from `ARGS` again or each start rotates it. "Sign out" in the sidebar removes the token from that browser only.

**What the token does not protect against.** Anything that runs as your user on the host can read the token file in the state directory, open the socket, and read `~/.claude`, with or without pitwall. Sessions are told not to: they get SDK deny rules for the whole state directory (token and socket, of every instance), for writes to the config directory (your favorites file) and for any shell command that names either, spelled absolute, with `~/` or with `$HOME/`, and for the commands that mint a login link, and the state directory is added to the sandbox's `denyRead` list. The sandbox itself is never switched on or off by pitwall: the addition combines with your own Claude Code settings, and takes effect when your settings enable the sandbox. Both are defense in depth, not a boundary, because a shell can still build a path another way. The agent can also run `make url` or `make status` and mint a login link, and the rules cannot stop it: they deny `Bash(*pitwall.sh*)` and `Bash(*bin/pitwall.js*)`, but a rule on `make` would break every project that has a Makefile. Treat the model, and any repository it works on, as able to get the token.

Also:

- The Unix socket has mode 0600 and is created under a restrictive umask, so it is never open to others, even for an instant. The state directory must be a real directory owned by you, not a symbolic link, and is created and kept at 0700, as is every directory the server creates above it. With a custom `--socket` the parent directory is never changed, and it is refused when group or world writable unless sticky. TCP mode (`--port`) binds 127.0.0.1 only: prefer the socket on shared hosts.
- The page, its scripts, styles and icons, and the web app manifest are served without the token, because browsers fetch them without it. The manifest holds the server name (`NAME`, the host name by default) and whether the server is local or remote, so whoever reaches the socket or the forwarded port can read both: set `NAME` to a neutral label if the host name is private.
- Model, tool and file output is untrusted: the UI builds DOM nodes only, with a strict CSP and Trusted Types, and links must be http or https. A link whose text differs from its address shows the host it goes to.
- Approvals are never given by the server: modes and rules stay Claude Code's business. "Always allow" only ever creates a session scoped rule and never writes your settings files. A request too large to display in full is denied with a notice rather than shown truncated. The one exception is what you type yourself: a message that starts with `!` runs as you, directly, like a command in a terminal, outside Claude Code's permission modes, deny rules (including the ones above that protect the state directory), hooks and sandbox. It runs without a terminal and in a process group of its own, which a timeout (2 minutes) or Stop kills. Its output goes to Claude and into the Claude Code transcript, with the token and secret looking values redacted; the command and output are never written to the server log or the trace.
- Limits apply everywhere: 1 MiB bodies (about 34 MiB on the two routes that take images and files), 16 sessions, 8 streams (a ninth is refused with 429, no open one is dropped), bounded event logs, history and input queues.
- Images (up to 4 per message, 5 MiB each, PNG, JPEG, GIF or WebP) are checked by type, canonical base64 and file signature before they reach Claude Code. The server keeps them in memory only. Claude Code itself stores the image data in its transcript under `~/.claude/projects`, as in a terminal, and a resumed session reads it from there. Viewing a sent image reads it back from that transcript and checks it again like an upload.
- Files (up to 4 per message, 256 KiB each, `.json`, `.yaml`, `.yml`, `.toml`, `.csv`, `.md` or `.txt`) are checked for their name, size and the absence of NUL characters, not for their syntax. Claude Code gets each one as a text block framed by `<attached-file>` and stores it in its transcript like the rest of the message; the page only shows the name and size.
- When auto mode cannot review a call, Claude Code denies it and, in a headless session, never asks. The server asks you instead, but only for the two exact messages Claude Code uses for that case. If you allow it, exactly that call (same tool, same input, same agent) is let through once, for 2 minutes at most, and not after a mode change. Any other denial, including a safety monitor block, stays denied.
- The token, login codes, prompts, tool input and output are never logged, except Claude Code stderr and error stacks with `--debug`, and values of environment variables whose names look secret, and common token shapes, are redacted from those. Control and bidirectional characters in a log line are escaped, so a message cannot forge a line or drive your terminal. The log (`pitwall.log`, mode 0600, opened without following symlinks, rotated at 2 MiB with 2 older files) is found with `make logs` or `node bin/pitwall.js logfile`.
- Each session keeps a bounded trace, sent only to a client that opts in with `trace=1`. It holds message types and counts, tool names and their permission decisions, the outcome and exit code of permission hooks, and server errors. It holds no prompts, outputs, tool input or denial reasons. Claude Code stderr is kept in it, clipped, so it can contain paths and fragments of commands.
- Known gap: Claude can edit your Claude Code user settings file when your permission mode lets it edit files, exactly as in a terminal. That file holds your hooks and default mode. If you do not want that, add deny rules for Edit and Write on it to your own permission rules.
- An uncaught exception is logged, the server closes and the socket is removed, and the process exits with 1.

Report a vulnerability as described in [SECURITY.md](SECURITY.md).

## MCP servers and sign in

The MCP button in a session's header opens the panel for that session's MCP servers, from every settings source Claude Code reads (user, project, plugin). It shows each server's status (connected, failed, needs sign in, pending, disabled), where it comes from, its tool count and the error of a failed one, and updates while you watch. Reconnect and Enable or Disable act on the live session. The page never receives a server's command, URL, headers or environment.

For a server that needs sign in, the panel offers Sign in:

<p align="center"><img src="docs/assets/mcp-sign-in.svg" alt="Animated sequence of an MCP sign in: the pitwall tab asks pitwall through the SSH tunnel, pitwall asks Claude Code to start the OAuth flow, Claude Code returns the authorization address and listens on a localhost callback on the host, pitwall runs xdg-open, the workspace opener forwards the page to your laptop browser, you approve, the provider redirects to the localhost callback, the workspace forwards it back to Claude Code, which trades the code for tokens and keeps them, and the panel shows the server connected." width="100%"></p>

1. It opens the authorization page with the host's browser opener (`$BROWSER`, `xdg-open` or `open`). On a remote workspace whose opener reaches your laptop and forwards local callbacks, sign in finishes there with nothing to paste. Start with `--no-host-browser` to skip this; the panel then links the page in a new tab.
2. After you approve, the browser ends on a `localhost` address that does not load, because Claude Code listens for it on the host. Copy that whole address from the address bar.
3. Paste it into the panel. The server accepts it only when it belongs to the pending sign in (same address, matching state, within 5 minutes), hands it to Claude Code once, and the server turns connected.

When the Claude Code on the host cannot start a sign in this way, the panel shows the terminal steps instead: run `claude` on the host, type `/mcp`, pick the server, choose Authenticate, then press Reconnect in the panel. Claude Code keeps the credentials, not pitwall, so Reconnect alone picks up a sign in that already exists.

## Troubleshooting

- **No login link:** `make url` prints a new one at any time. "Link expired or already used": run `make url` again. The link must be opened in the browser that has the SSH forward, on the laptop port it names.
- **"pitwall is already running" or "already running" from the server:** another server holds the socket. Stop it first, or give the second one its own `SESSION`.
- **`channel 1: open failed: connect failed` floods a terminal:** the page is retrying while the server is down, through the tunnel of that terminal. The lines stop once the server is back; to keep them out of your shell, see [A tunnel of its own](#a-tunnel-of-its-own).
- **The token was rotated:** open the link printed after `--rotate-token`. Browsers that were signed in need one.
- **A Claude Code sign in does not open a browser on the laptop:** the server runs in tmux with the environment of the shell that started it, and a browser opener forwarded by your SSH session (a `BROWSER` variable, a remote opener, `SSH_AUTH_SOCK`) is only there if it was started from that session. Run `make restart` from the current SSH session.
- **Tools fail with sandbox errors:** if your Claude Code settings enable the sandbox and the host cannot run it (for example the dependency or the user namespaces are missing), commands fail in every terminal session too. pitwall does not switch the sandbox on or off, so fix it with Claude Code's own `sandbox` settings.
- **An MCP server shows needs sign in:** use Sign in in the MCP panel, see above, then Reconnect.
- **`make doctor` fails on the sign in:** run `claude` once on the host and sign in, or set `ANTHROPIC_API_KEY` in the environment you start the server from.
- **"tmux server ... was not started by pitwall" or "was started for another pitwall":** a tmux server with that name exists without our tag, or belongs to another checkout. It is left alone. Use another `SESSION`, or stop it yourself with `tmux -L <name> kill-server` if it is yours.
- **"SESSION default is reserved":** use another name. "SESSION must be ...", "LAST must be ...", ".env line 3: unknown key ...": `scripts/pitwall.sh` checks its settings before it runs anything.
- **"Socket path is longer than N bytes":** a Unix socket path is limited to 103 bytes on macOS and 107 on Linux. Use a shorter `SESSION`, `XDG_STATE_HOME` or `--socket`.
- **Started inside Claude Code:** some variables are stripped. Start it from a plain terminal, in tmux, not from Claude's sandbox.
- **A session stays on "Waiting for your answer":** an approval is pending. Check other tabs and sessions.
- **No tmux:** run `node bin/pitwall.js` in a terminal with the flags you need, and `node bin/pitwall.js url` for the login link.

## Tips and tricks

### A tunnel of its own

With the `LocalForward` on the entry you use for shells, the tunnel lives and dies with your shell, and while the server restarts ssh prints `channel 1: open failed: connect failed: ...` in it for every request the page retries. A `Host` entry for the tunnel alone keeps those lines out of your way:

```
Host devbox-pitwall
  HostName <devbox-host>
  User <user>
  SessionType none
  ExitOnForwardFailure yes
  ServerAliveInterval 30
  LocalForward 127.0.0.1:33044 /home/<user>/.local/state/pitwall/tunnel.sock
```

Remove the `LocalForward` from your shell entry: every shell would try to bind the laptop port again and, with `ExitOnForwardFailure`, fail.

If your shell entry forwards other sockets that Claude Code relies on, such as a `RemoteForward` for a browser opener, a proxy or a local service, copy those lines to this entry too. The tunnel is the connection that stays open, so the forwards it carries keep working after your shells close. Only forwards to a fixed address carry over this way. `ForwardAgent` makes a new socket for each connection, and the server keeps the `SSH_AUTH_SOCK` of the shell that ran `make start`.

- **In a pane you never look at:** run `ssh devbox-pitwall` in a terminal pane or tmux window you keep open. `SessionType none` opens no shell, like `ssh -N` (OpenSSH 8.7 or newer), so the pane holds only the tunnel and its messages. Ctrl-C closes it.
- **In the background:** `ssh -f devbox-pitwall` connects, then detaches. To close it, end the process that holds the laptop port:

  ```
  pkill -f 'ssh.*devbox-pitwall'
  ```

  or, by port, `kill "$(lsof -t -iTCP:33044 -sTCP:LISTEN)"`. Before a new one, check that none is left over: with `ExitOnForwardFailure yes`, a second one exits at once with `bind ... Address already in use`.

## Development

`make check` (or `npm run check`) runs format, lint, typecheck and tests. Tests use `node --test` with a fake agent and never call the real SDK. See [CONTRIBUTING.md](CONTRIBUTING.md).

- `src/server`: the backend. `sdk.js` is the only file importing the SDK, `normalize.js` turns SDK messages into the event protocol, `session.js` owns one Claude Code query, `app.js` is the HTTP pipeline.
- `src/protocol.js`: the shared types of the wire protocol. `docs/protocol.md` describes the wire in full.
- `src/web`: the frontend, plain ES modules with no build step.
- `scripts/pitwall.sh` and the `Makefile`: start, stop and doctor, in tmux.
- `test/server`, `test/web`, `test/helpers`: the tests, and the fake agent and stubs they share.

## License and affiliation

pitwall is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic. The MIT license in [LICENSE](LICENSE) covers the code of this repository only, except `src/web/js/vendor/prism.js`, which is [Prism](https://prismjs.com) under its own MIT license, kept at the top of the file. Claude Code and the Claude Agent SDK, which pitwall installs as a dependency, are Anthropic's, under Anthropic's own terms.
