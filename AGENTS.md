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
make doctor | start | stop | status | url | logs | restart | attach
```

- `make` targets only call `scripts/pitwall.sh` (a large bash script holding all start/stop/doctor logic, tested by `test/server/pitwall-script.test.js` with stubs in `test/helpers/stubs`). Settings come from `make VAR=value`, then `.env`, then defaults. Variables of the shell are deliberately never read. Edits to the Makefile's `SETTINGS` list or the script's `CONFIG_KEYS` / `option_setting` must stay in sync with `.env.example` and the README tables.
- Do not run `make start` casually: it starts a detached tmux server and mints login links. Tests never start a real server, tmux or SDK outside a temp directory.
- No CI config exists in the working tree (`.github/workflows/check.yml` is deleted); `npm run check` is the gate.

## Layout

- `bin/pitwall.js`: checks the Node version, then calls `main()` from `src/server/main.js`, and force exits after a 3 s backstop.
- `src/server/`: backend, flat directory, one concern per file. Flow: `main.js` (CLI, listen, token, login code, logging, pid file) -> `app.js` (HTTP pipeline: security headers, Host/Origin checks, auth, login throttle, body limits) -> `router.js` + `routes.js` (route table, maps domain errors to HTTP) -> `session-manager.js` (live sessions, max 8) -> `session.js` (one Claude Code query) -> `normalize.js` (SDK messages to wire events) -> `stream.js`/`sse.js`/`event-log.js` (SSE to the browser). Also `permission-broker.js` (approvals), `history.js`/`cleanup.js` (past sessions), `mcp.js`/`mcp-auth.js`, `validate.js` (strict body validation), `deny-rules.js`.
- `src/server/sdk.js` is the only file that may import the SDK (ESLint `no-restricted-imports` enforces it). Everything else receives an `Agent` object by injection, which is how the tests swap in `test/helpers/fake-agent.js`.
- `src/protocol.js`: JSDoc typedefs of everything crossing the wire, shared by server and web. Change it together with `docs/protocol.md` and the code using it.
- `src/server/constants.js`: every server limit is a named constant here. Do not inline magic numbers. The web has its own `src/web/js/constants.js`; clients read server limits from `/api/info` `limits` instead of copying them.
- `src/web/`: browser app served as static files, ES modules with no bundler. `js/lib/` is pure logic (store/reducer, feed, transcript, selectors), `js/net/` is fetch/SSE, `js/ui/` is DOM building, `js/main.js` wires them.
- `test/server`, `test/web` (pure logic), `test/web/dom` (UI against a fake DOM in `test/web/dom/dom.js`), `test/helpers` (fake agent, SDK message fixtures, temp dirs, `wait.js`).

## Gotchas

- **`src/web/files.json` is a manifest.** Adding, renaming or deleting any file under `src/web` requires updating it (and `modulepreload` links in `index.html` where relevant). `test/web/files.test.js` fails otherwise. Only `.html`, `.css`, `.js`, `.svg` are servable. `src/web/themes` is the exception: the server reads every theme folder itself (`src/server/themes.js`), so a theme is never listed.
- **Two tsconfigs with different `lib`/`types`.** Server project: Node types, includes `bin`, `src/server`, `src/web/js/lib`, `src/web/js/net`, and `test` except `test/web/dom`. Web project: DOM types, includes `src/web/js` and `test/web/dom`. Code in `src/web/js/lib` and `net` must typecheck under both, so it cannot assume DOM or Node globals beyond the few allowed in `eslint.config.js` (`URL` for lib, a short fetch/timer list for net). `checkJs` is strict: types come from JSDoc.
- **No HTML sinks in the web app.** ESLint bans `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, `srcdoc` and `on*` attributes. Build DOM nodes. The page runs with a strict CSP and Trusted Types.
- **Identifier length rule is linted:** at least 3 characters, exceptions `i j k a b req res err` (plus `t` in tests). `a`/`b` only for the two sides of a comparison or swap. Also enforced: `curly: all`, `eqeqeq`, no nested ternaries, `prefer-const`, `object-shorthand`, unused vars must start with `_`.
- **Security is part of the design.** The token is never logged, never in a URL or cookie; login codes are one time and stored hashed; state dir is 0700 and the socket 0600; `ROOT` containment uses `realpath`; log output is scrubbed (`scrub.js`). Read the README "Security model" before touching `app.js`, `token.js`, `login-codes.js`, `listen.js`, `deny-rules.js`, `env.js` or `scrub.js`, and keep the `docs/protocol.md` request pipeline in step with `app.js`.
- Socket paths are limited to 103 bytes (macOS) or 107 (Linux), which matters for temp dirs in tests and for state dir names.
- On macOS, a few tests fail independent of the Node version (the chunked 413 test in `app.test.js`, the 107 byte socket and `readStartTime` tests, and the `doctor` script tests that crash bash 3.2 in `byte_length`). Run with `TMPDIR=/tmp` to keep socket paths short.
- `.env`, `*.log`, tokens, pid files and `instances/` are gitignored. `package-lock.json` is prettier-ignored.

## Conventions

- Prettier: single quotes, width 100, trailing commas everywhere, LF, 2 spaces (tabs in the Makefile). Markdown uses `proseWrap: never`: never hard wrap prose.
- Comments explain why, never what. Types are JSDoc (`@param`, `@typedef`), not `.ts` files. Factories like `createX({deps})` with injected `now`, `env`, `agent`, `log` are the dominant pattern; follow it rather than importing singletons, so tests can inject.
- Domain errors are thrown by the session layer and only `routes.js` maps them to HTTP statuses; unknown failures become a generic 500 `internal`.
- Tests: `node:test` + `node:assert/strict`, table driven, wait for events (`test/helpers/wait.js`) instead of sleeping, clean up temp dirs and sockets they create (`test/helpers/tmp.js`). Use `test/helpers/manager.js` (`setupManager`) and the fake agent for session level tests, and `sdk-fixtures.js` for SDK message shapes.
