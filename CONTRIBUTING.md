# Contributing

## Set up

You need Node 26 or newer, `make` and `tmux`. Then:

```sh
npm ci
make check
```

`make check` runs prettier, eslint, the type check and every test, and it is what the CI runs. Run `make doctor` to see whether a machine can run the server.

## Layout

- `src/server`: the HTTP server, the session layer over the Claude Agent SDK and the command line. Only `src/server/sdk.js` imports the SDK.
- `src/web`: the browser app, plain JavaScript modules without a build step. `files.json` lists what the server serves.
- `src/protocol.js`: every type that crosses the wire. `docs/protocol.md` describes the behavior.
- `scripts/pitwall.sh`: the `make start`, `stop`, `status` and `doctor` logic.
- `test`: `node --test`, with the fake agent in `test/helpers` standing in for Claude Code. No test starts the real SDK, a real tmux or a real server outside a temporary directory.

## Conventions

- Change `src/protocol.js` and `docs/protocol.md` together with the code that uses them.
- Every server limit is a named constant in `src/server/constants.js`.
- Tests are table driven, wait for events instead of sleeping, and clean up what they create.
- Comments say why, never what. Variable names have at least three characters, except the usual `i`, `j`, `k`, `req`, `res` and `err`.
- No dependency is added without a discussion: the runtime has one on purpose.

Send a pull request with a short description of the problem and how you checked the fix.
