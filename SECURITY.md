# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the private vulnerability reporting of the repository on GitHub (the Security tab, "Report a vulnerability"). Include what you did, what you expected and what happened, and the version from `node bin/pitwall.js --version`. You will get an answer as soon as the maintainer can read it.

## Scope

pitwall is a local tool: it listens on a Unix socket (or `127.0.0.1` with `--port`) of a host you control, and you reach it through an SSH forward. What counts as a vulnerability:

- a way for something other than the person holding the token to use the server (authentication, login codes, Host and Origin checks, the static file handler);
- a way for text that Claude Code, an MCP server or a repository produces to run script in the page, or to forge what the page shows;
- a way to make the server read or write outside the root it was started with;
- a leak of the token, a login code or an authorization code to a log, a trace, a URL or another user.

Not in scope: what Claude Code itself does with the permissions you grant in a session, and attacks that need the attacker to already run code as your user on the host (anything running as you can read the token file; the README explains the model and what is only defense in depth).

## Supported versions

Only the latest release receives fixes.
