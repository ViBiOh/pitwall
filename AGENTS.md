# AGENTS.md

pitwall is a web UI for Claude Code on remote hosts. One Node process (>=26, ESM, plain JavaScript checked by `tsc`, no build step) serves a browser app over a Unix socket (reached through an SSH forward) and drives Claude Code sessions through `@anthropic-ai/claude-agent-sdk`. The only runtime dependency is the SDK, on purpose: do not add dependencies without discussion. README.md (user and security docs), CONTRIBUTING.md and `docs/protocol.md` (wire protocol) are authoritative; read them for details.

## Commands

```sh
npm ci                                   # never --omit=optional: the Claude Code binary is an optional dependency
npm run check                            # = make check: format:check, lint, typecheck, test
npm test                                 # node --test --test-timeout=30000 "test/**/*.test.js"
node --test test/server/session.test.js  # one test file
node --test --test-name-pattern="x" test/server/session.test.js
npm run lint
npm run typecheck                        # two projects: tsconfig.server.json and tsconfig.web.json
npm run format                           # prettier --write .
node bin/pitwall.js --help               # server flags; run it directly when tmux is unavailable
make install                             # npm ci, then the interactive init, then doctor
make help | init | config | doctor | start | stop | restart | status | url | logs | attach | check
```

- `make` targets only call `scripts/pitwall.sh` (a large bash script holding all start/stop/doctor logic, tested by `test/server/pitwall-script.test.js` with stubs in `test/helpers/stubs`). Settings come from `make VAR=value`, then `.env`, then defaults. Variables of the shell are deliberately never read. Edits to the Makefile's `SETTINGS` list or the script's `CONFIG_KEYS` / `option_setting` must stay in sync with `.env.example` and the README tables.
- Do not run `make start` casually: it starts a detached tmux server and mints login links. Tests never start a real server, tmux or SDK outside a temp directory.
- No CI config exists in the working tree; `npm run check` is the gate.

## Layout

- `bin/pitwall.js`: checks the Node version, then calls `main()` from `src/server/main.js`, and force exits after a 3 s backstop.
- `src/server/`: backend, flat directory, one concern per file. Flow: `main.js` (CLI, listen, token, login code, logging, pid file) -> `app.js` (HTTP pipeline: security headers, Host/Origin checks, auth, login throttle, body limits) -> `router.js` + `routes.js` (route table, maps domain errors to HTTP) -> `session-manager.js` (live sessions, max 16) -> `session.js` (one Claude Code query) -> `normalize.js` (SDK messages to wire events) -> `stream.js`/`sse.js`/`event-log.js` (SSE to the browser). Also `permission-broker.js` (approvals), `history.js`/`cleanup.js` (past sessions), `mcp.js`/`mcp-auth.js`, `validate.js` (strict body validation), `deny-rules.js`. Run `ls src/server` for the rest: each file name says its concern.
- `!` shell commands: `session-manager.js` injects `createShellRunner` (`shell.js`) into `session.js`, whose `outbox.js` queues them with the held messages and runs them between Claude Code turns; `shell-tags.js` writes and parses the `<bash-input>`/`<bash-stdout>` shape Claude Code uses for them. Tests swap in `test/helpers/fake-shell.js`.
- Live sessions survive a restart through `live-list.js` (a list in the state dir), restored on start by `manager.restore` (`session-manager.js`), which `app.js` calls.
- Themes: each `src/web/themes/<id>/` holds a `theme.json` (CSS properties, rules, keyframes, wake word) and its SVG assets. `src/server/themes.js` validates them at start, builds `/themes.css` and serves the assets; a broken theme stops the server. The web side is `js/lib/theme.js`, `js/ui/theme-effects.js` and `js/ui/wake-overlay.js`.
- `src/server/sdk.js` is the only file that may import the SDK (ESLint `no-restricted-imports` enforces it). Everything else receives an `Agent` object by injection, which is how the tests swap in `test/helpers/fake-agent.js`.
- `src/protocol.js`: JSDoc typedefs of everything crossing the wire, shared by server and web. Change it together with `docs/protocol.md` and the code using it.
- `src/server/constants.js`: every server limit is a named constant here. Do not inline magic numbers. The web has its own `src/web/js/constants.js`; clients read server limits from `/api/info` `limits` instead of copying them.
- `src/web/`: browser app served as static files, ES modules with no bundler. `js/lib/` is pure logic (store/reducer, feed, transcript, selectors), `js/net/` is fetch/SSE, `js/ui/` is DOM building, `js/main.js` is the composition root: it builds the store and api, the factories with injected timers (`lib/stream-controller.js`, `lib/drafts.js`, `lib/toaster.js`, `ui/theme-effects.js`) and the actions. Code is coloured by `lib/highlight.js`, which maps the tokens of the vendored Prism to a few `syn-*` kinds: `highlightNodes` builds the nodes for markdown code blocks, and `ui/code.js` `highlighted` for every other code view (Bash commands, JSON input, `!` commands, the resume command, diff lines by `languageOfPath`, code in user messages, which `splitWritten` in `lib/markdown.js` picks out with the parser's own fence and code span rules). The model and effort selectors of the header are both `ui/choice-select.js`, fed by `modelChoices` and `effortChoices` in `lib/models.js`. Listbox navigation helpers live in `lib/listbox.js` and `ui/listbox.js`, the Up/Down recall and slash menu decisions in `lib/recall.js` and `lib/commands.js`. `js/ui/app.js` renders every component from the store, batched in one `requestAnimationFrame`.
- `test/server`, `test/web` (pure logic), `test/web/dom` (UI against a fake DOM in `test/web/dom/dom.js`), `test/helpers` (fake agent, fake shell, SDK message fixtures, `startTestApp`, temp dirs, `wait.js`).

## Gotchas

- **`src/web/files.json` is a manifest.** Adding, renaming or deleting any file under `src/web` requires updating it (and `modulepreload` links in `index.html` where relevant). `test/web/files.test.js` fails otherwise. Only `.html`, `.css`, `.js`, `.svg` are servable; the server builds the web app manifest itself at startup. `src/web/themes` is the exception: the server reads every theme folder itself (`src/server/themes.js`), so a theme is never listed.
- **Two tsconfigs with different `lib`/`types`.** Server project: Node types, includes `bin`, `src/server`, `src/web/js/lib`, `src/web/js/net`, and `test` except `test/web/dom`. Web project: DOM types, includes `src/web/js` and `test/web/dom`. Code in `src/web/js/lib` and `net` must typecheck under both, so it cannot assume DOM or Node globals beyond the few allowed in `eslint.config.js` (`URL` for lib, a short fetch/timer list for net). `checkJs` is strict: types come from JSDoc.
- **No HTML sinks in the web app.** ESLint bans `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, `srcdoc` and `on*` attributes. Build DOM nodes. The page runs with a strict CSP and Trusted Types.
- **Identifier length rule is linted:** at least 3 characters, exceptions `i j k a b req res err` (plus `t` in tests). `a`/`b` only for the two sides of a comparison or swap. Also enforced: `curly: all`, `eqeqeq`, no nested ternaries, `prefer-const`, `object-shorthand`, unused vars must start with `_`.
- **Security is part of the design.** The token is never logged, never in a URL or cookie; login codes are one time and stored hashed; state dir is 0700 and the socket 0600; `ROOT` containment uses `realpath`; log output is scrubbed (`scrub.js`). Read the README "Security model" before touching `app.js`, `token.js`, `login-codes.js`, `listen.js`, `deny-rules.js`, `env.js` or `scrub.js`, and keep the `docs/protocol.md` request pipeline in step with `app.js`.
- **Focus depends on the render order in `ui/app.js`.** Overlays remember the element that opened them and give the focus back when they close, and the page behind a modal overlay is `inert`, where browsers ignore `focus()`. So `render` frees the page before the component updates and makes it inert after them, and the switcher updates after the dialogs it can replace. A component that moves focus must keep that order; the fake DOM honors `inert` so `test/web/dom/app.test.js` catches a lost focus.
- **Overlays are listed in one place**, `openOverlays` in `js/lib/selectors.js`, in Escape priority order (dialog, activity focus, picker, switcher, help, header popover, drawer). `ui/app.js` derives `modal`, `overlayOpen`, the `close` command and `closeOverlays` from it, with a `closers` table keyed by overlay name. A new dialog goes in `openOverlays`, `hasModal` when it covers the page, and `closers`; a new header popover is one more `ui.popover` name and one more `popovers` entry in `ui/header.js`.
- **`src/web/js/vendor/prism.js` is generated** by `scripts/vendor-prism.sh` (pinned version and language list): rerun the script, never edit the file. eslint, prettier and the HTML sink scan of `test/web/files.test.js` skip it. Only `Prism.tokenize` is used; the file sets `Prism.manual` before the core so its automatic highlighting, which assigns `innerHTML`, never runs (Trusted Types would refuse it anyway), and a test checks that guard.
- Socket paths are limited to 103 bytes (macOS) or 107 (Linux), which matters for temp dirs in tests and for state dir names.
- On macOS, a few tests fail independent of the Node version (the chunked 413 test in `app.test.js`, the 107 byte socket and `readStartTime` tests). Run with `TMPDIR=/tmp` to keep socket paths short.
- `.env`, `*.log`, tokens, pid files and `instances/` are gitignored. `package-lock.json` is prettier-ignored.
- **An agent may itself run inside pitwall.** Then pitwall's deny rules refuse any Bash command naming the start script or the CLI entry point and any read of the state dir, so `make status`, the CLI and the socket are for the user to run. The live server and the agent's `claude` binary run from this checkout's `node_modules`: verify a dependency bump in a `git archive HEAD` copy under `$TMPDIR` (`npm ci` then `npm run check`), never with `npm ci` in place.
- **The server reads `src/web` once at startup.** After a web change, restart the server, then reload the tab; static files are sent with `Cache-Control: no-store`, so a plain reload is enough.
- **Native `title` tooltips are flaky in the installed Chrome app window on macOS** (they show only after moving the cursor again) while a regular tab works. When a tooltip "randomly" fails, check it in a tab before changing rendering code.

## Conventions

- Prettier: single quotes, width 100, trailing commas everywhere, LF, 2 spaces (tabs in the Makefile). Markdown uses `proseWrap: never`: never hard wrap prose.
- Comments explain why, never what. Types are JSDoc (`@param`, `@typedef`), not `.ts` files. Factories like `createX({deps})` with injected `now`, `env`, `agent`, `log` are the dominant pattern; follow it rather than importing singletons, so tests can inject.
- Domain errors are thrown by the session layer and only `routes.js` maps them to HTTP statuses; unknown failures become a generic 500 `internal`.
- Tests: `node:test` + `node:assert/strict`, table driven, wait for events (`test/helpers/wait.js`) instead of sleeping, clean up temp dirs and sockets they create (`test/helpers/tmp.js`). Use `test/helpers/manager.js` (`setupManager`) and the fake agent for session level tests, and `sdk-fixtures.js` for SDK message shapes.
